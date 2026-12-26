// Voice and video calls with WebRTC.
//
// Every pair of people has one connection with three fixed lanes: microphone, camera, screen.
// The lanes are agreed once; muting, turning the camera on or sharing a screen only swaps what
// goes into a lane. That avoids renegotiation, which is where Safari and Chrome tend to disagree.
// The person who joins later always makes the offer, so two offers never collide.
import { create } from 'zustand'
import type { CallState, IceConfig, JoinResult, ServerEvents, SignalData } from '../../../shared/types'
import { usePrefs } from './prefs'
import { adapt, bestLevel, healthOf, LEVELS, newAdapt, PAUSED, type Adapt, type Health } from './quality'
import { socket } from './socket'
import { playJoin, playLeave, startRinging, stopRinging } from './sound'
import { toast, useStore } from './store'

export interface PeerView {
  state: 'connecting' | 'connected' | 'reconnecting' | 'failed'
  audio: MediaStream
  camera: MediaStream
  screen: MediaStream
  health: Health
}

interface CallView {
  channelId: number | null
  status: 'idle' | 'joining' | 'active' | 'reconnecting'
  muted: boolean
  hasMic: boolean
  camera: MediaStream | null
  screen: MediaStream | null
  peers: Record<number, PeerView>
  speaking: Record<number, boolean>
  health: Health
  /** Our own video is off for someone because the connection is too weak. */
  videoPaused: boolean
  /** Someone's connection is going through a relay server. */
  relayed: boolean
  /** The browser blocked sound until the person clicks. */
  needsClick: boolean
  busy: boolean
}

const IDLE: CallView = {
  channelId: null,
  status: 'idle',
  muted: false,
  hasMic: true,
  camera: null,
  screen: null,
  peers: {},
  speaking: {},
  health: 'good',
  videoPaused: false,
  relayed: false,
  needsClick: false,
  busy: false,
}

export const useCall = create<CallView>(() => IDLE)
const { getState: view, setState: setView } = useCall

interface Peer {
  userId: number
  sid: string
  pc: RTCPeerConnection
  offerer: boolean
  lanes: { mic: RTCRtpTransceiver; camera: RTCRtpTransceiver; screen: RTCRtpTransceiver } | null
  waitingIce: RTCIceCandidateInit[]
  adapt: Adapt
  /** False while the other person's tab is hidden, so we don't encode video nobody sees. */
  wantsVideo: boolean
  everConnected: boolean
  startedAt: number
  retryTimer: number | undefined
  last: { bytes: number; at: number }
  /** When each of the other side's loss reports was made and first seen here. */
  reports: Map<string, { stamp: number; at: number }>
  /** Voice packets counted at the last check. */
  heard: { got: number; lost: number }
}

let mySid = ''
let ice: IceConfig = { iceServers: [], hasTurn: false, forceRelay: false }
let micTrack: MediaStreamTrack | null = null
let peers = new Map<number, Peer>()
let earlySignals: Parameters<ServerEvents['call:signal']>[0][] = []
let statsTimer: number | undefined
let speakTimer: number | undefined
let meter: { analyser: AnalyserNode; ctx: AudioContext; data: Uint8Array<ArrayBuffer> } | null = null

const me = () => useStore.getState().me.id
const patchPeer = (userId: number, change: Partial<PeerView>) => setView((v) => (v.peers[userId] ? { peers: { ...v.peers, [userId]: { ...v.peers[userId], ...change } } } : {}))

// ---- What this browser and network can do ----

/** Null when calls can work, otherwise a sentence that explains why not. */
export function callsUnavailable(): string | null {
  if (!window.isSecureContext) return 'Calls need a secure (https) address. Ask whoever runs this Hallway to turn on HTTPS.'
  if (!('RTCPeerConnection' in window) || !navigator.mediaDevices?.getUserMedia) return 'Calls are turned off in this browser. Your school may have disabled them. Messages still work.'
  return null
}
export const canShareScreen = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function'

const denied = (e: unknown, what: 'microphone' | 'camera') => {
  switch ((e as DOMException)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return `Hallway isn’t allowed to use your ${what}. Click the icon next to the web address to allow it. On a school Mac, this may be set by your school.`
    case 'NotFoundError':
    case 'OverconstrainedError':
      return `No ${what} was found. Check that it’s connected.`
    case 'NotReadableError':
    case 'AbortError':
      return `Your ${what} is being used by another app. Close that app and try again.`
    default:
      return `Your ${what} couldn’t be started.`
  }
}

// ---- Microphone and camera ----

const audioWish = (id: string): MediaTrackConstraints => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(id ? { deviceId: { ideal: id } } : {}) })
const videoWish = (id: string): MediaTrackConstraints => ({ ...captureSize(), ...(id ? { deviceId: { ideal: id } } : { facingMode: 'user' }) })

/** In bigger calls nobody receives a large picture, so don't capture one. */
function captureSize(): MediaTrackConstraints {
  const small = bestLevel(usePrefs.getState().quality, Math.max(1, peers.size)) >= 2
  return small ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 24 } } : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }
}

async function openMic() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioWish(usePrefs.getState().micId) })
  const track = stream.getAudioTracks()[0]
  track.onended = () => {
    // Unplugged headset: fall back to whatever microphone is left.
    if (micTrack === track && view().status !== 'idle') void switchMic()
  }
  return track
}

function startMeter(track: MediaStreamTrack) {
  stopMeter()
  const Ctx = window.AudioContext ?? (window as any).webkitAudioContext
  if (!Ctx) return
  const ctx: AudioContext = new Ctx()
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 512
  ctx.createMediaStreamSource(new MediaStream([track])).connect(analyser)
  meter = { analyser, ctx, data: new Uint8Array(analyser.fftSize) }
}
function stopMeter() {
  void meter?.ctx.close().catch(() => {})
  meter = null
}
export function levelOf(m: { analyser: AnalyserNode; data: Uint8Array<ArrayBuffer> }) {
  m.analyser.getByteTimeDomainData(m.data)
  let sum = 0
  for (const x of m.data) sum += ((x - 128) / 128) ** 2
  return Math.sqrt(sum / m.data.length)
}

// ---- Joining and leaving ----

export async function join(channelId: number, opts: { camera?: boolean; ring?: boolean } = {}) {
  const problem = callsUnavailable()
  if (problem) return toast(problem, 'error')
  if (view().status === 'joining' || (view().channelId === channelId && view().status !== 'idle')) return
  if (!socket?.connected) return toast('You’re offline right now, so calls can’t start.', 'error')
  if (view().status !== 'idle') leave()

  setView({ ...IDLE, channelId, status: 'joining' })
  stopRinging()
  const cancelled = () => view().channelId !== channelId || view().status !== 'joining'

  let hasMic = true
  try {
    micTrack = await openMic()
  } catch (e) {
    hasMic = false
    toast(`${denied(e, 'microphone')} You can still listen.`, 'error')
  }
  let camera: MediaStream | null = null
  if (opts.camera && !cancelled()) {
    try {
      camera = await navigator.mediaDevices.getUserMedia({ video: videoWish(usePrefs.getState().cameraId) })
    } catch (e) {
      toast(`${denied(e, 'camera')} Joining with voice only.`, 'error')
    }
  }
  if (cancelled()) {
    camera?.getTracks().forEach((t) => t.stop())
    if (view().status === 'idle') stopMic()
    return
  }
  const muted = !hasMic
  setView({ hasMic, muted, camera })
  if (micTrack) startMeter(micTrack)

  const res = await new Promise<{ ok: true; data: JoinResult } | { ok: false; error: string }>((resolve) =>
    socket!.timeout(12_000).emit('call:join', { channelId, camera: !!camera, muted, ring: opts.ring ?? true }, (err: Error | null, r: any) => resolve(err ? { ok: false, error: 'The call didn’t connect. Check your connection and try again.' } : r)),
  )
  if (cancelled()) {
    if (res.ok) socket?.emit('call:leave')
    return
  }
  if (!res.ok) {
    cleanUp()
    return toast(res.error, 'error')
  }
  if (useStore.getState().me.settings.hideIp && !res.data.ice.hasTurn) {
    socket?.emit('call:leave')
    cleanUp()
    return toast('You chose to hide your IP address in calls, but this Hallway has no relay server. Turn that off in Settings → Privacy to join calls.', 'error')
  }
  begin(res.data)
  if (Object.keys(view().peers).length === 0 && res.data.call.ringing.length) startRinging('outgoing')
  else playJoin()
}

function begin({ call, sid, ice: servers }: JoinResult) {
  mySid = sid
  ice = servers
  setView({ status: 'active' })
  for (const p of call.participants) if (p.userId !== me()) createPeer(p.userId, p.sid, true)
  statsTimer = window.setInterval(() => void checkStats(), 2500)
  speakTimer = window.setInterval(checkSpeaking, 200)
  const early = earlySignals
  earlySignals = []
  early.forEach(onSignal)
}

export function leave(tellServer = true) {
  if (view().status === 'idle') return
  if (tellServer) socket?.emit('call:leave')
  if (view().status !== 'joining') playLeave()
  cleanUp()
}

function stopMic() {
  if (micTrack) micTrack.onended = null
  micTrack?.stop()
  micTrack = null
  stopMeter()
}

function cleanUp() {
  clearInterval(statsTimer)
  clearInterval(speakTimer)
  stopRinging()
  for (const p of peers.values()) closePeer(p)
  peers = new Map()
  earlySignals = []
  stopMic()
  for (const s of [view().camera, view().screen]) s?.getTracks().forEach((t) => ((t.onended = null), t.stop()))
  exitPictureInPicture()
  setView(IDLE, true)
}

// ---- Controls ----

export function toggleMute() {
  const { status, muted, hasMic } = view()
  if (status === 'idle') return
  if (!hasMic) return void retryMic()
  if (micTrack) micTrack.enabled = muted
  setView({ muted: !muted })
  socket?.emit('call:update', { muted: !muted })
}

async function retryMic() {
  try {
    await switchMic(true)
    setView({ hasMic: true, muted: false })
    socket?.emit('call:update', { muted: false })
  } catch (e) {
    toast(denied(e, 'microphone'), 'error')
  }
}

export async function switchMic(rethrow = false) {
  if (view().status === 'idle') return
  try {
    const next = await openMic()
    if (view().status === 'idle') return next.stop()
    if (micTrack) micTrack.onended = null
    micTrack?.stop()
    micTrack = next
    next.enabled = !view().muted || !view().hasMic
    startMeter(next)
    for (const p of peers.values()) await p.lanes?.mic.sender.replaceTrack(next)
  } catch (e) {
    if (rethrow) throw e
    toast(denied(e, 'microphone'), 'error')
  }
}

export async function toggleCamera() {
  if (view().busy || view().status === 'idle') return
  setView({ busy: true })
  try {
    if (view().camera) await setCamera(null)
    else await setCamera(await navigator.mediaDevices.getUserMedia({ video: videoWish(usePrefs.getState().cameraId) }))
  } catch (e) {
    toast(denied(e, 'camera'), 'error')
  } finally {
    if (view().status !== 'idle') setView({ busy: false })
  }
}

async function setCamera(stream: MediaStream | null) {
  if (view().status === 'idle') return stream?.getTracks().forEach((t) => t.stop())
  view().camera?.getTracks().forEach((t) => ((t.onended = null), t.stop()))
  const track = stream?.getVideoTracks()[0] ?? null
  if (track) track.onended = () => void setCamera(null)
  setView({ camera: stream, videoPaused: false })
  for (const p of peers.values()) {
    await p.lanes?.camera.sender.replaceTrack(track)
    await applyLevel(p)
  }
  socket?.emit('call:update', { camera: !!track })
}

export async function switchCamera() {
  if (!view().camera) return
  try {
    // Safari allows only one open camera, so close the old one first.
    view().camera?.getTracks().forEach((t) => t.stop())
    await setCamera(await navigator.mediaDevices.getUserMedia({ video: videoWish(usePrefs.getState().cameraId) }))
  } catch (e) {
    await setCamera(null)
    toast(denied(e, 'camera'), 'error')
  }
}

export async function toggleScreen() {
  if (view().status === 'idle') return
  if (view().screen) return setScreen(null)
  if (!canShareScreen()) return toast('This browser can’t share the screen.', 'error')
  try {
    await setScreen(await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 12, max: 15 }, width: { max: 1920 }, height: { max: 1200 } }, audio: false }))
  } catch (e) {
    // Closing the picker is not an error, but Safari and Chrome report a policy block the same way.
    if ((e as DOMException)?.name === 'NotAllowedError') toast('Screen sharing didn’t start. If you didn’t cancel it, check System Settings → Privacy & Security → Screen Recording, or ask whether your school allows it.')
    else toast('Screen sharing couldn’t start.', 'error')
  }
}

async function setScreen(stream: MediaStream | null) {
  if (view().status === 'idle') return stream?.getTracks().forEach((t) => t.stop())
  view().screen?.getTracks().forEach((t) => ((t.onended = null), t.stop()))
  const track = stream?.getVideoTracks()[0] ?? null
  if (track) {
    track.contentHint = 'detail' // keep text sharp
    track.onended = () => void setScreen(null) // the browser's own "Stop sharing" button
  }
  setView({ screen: stream })
  for (const p of peers.values()) {
    await p.lanes?.screen.sender.replaceTrack(track)
    await applyLevel(p)
  }
  socket?.emit('call:update', { screen: !!track })
}

// ---- Connections ----

function createPeer(userId: number, sid: string, offerer: boolean): Peer {
  const old = peers.get(userId)
  if (old) closePeer(old)
  const s = useStore.getState()
  // A direct connection shows each side's IP address to the other, so only friends connect directly
  // when a relay is available.
  const relay = ice.hasTurn && (ice.forceRelay || s.me.settings.hideIp || !s.friends.friends.includes(userId))
  const pc = new RTCPeerConnection({ iceServers: ice.iceServers, iceTransportPolicy: relay ? 'relay' : 'all', bundlePolicy: 'max-bundle' })
  const p: Peer = {
    userId, sid, pc, offerer, lanes: null, waitingIce: [], wantsVideo: true, everConnected: false, startedAt: Date.now(), retryTimer: undefined, last: { bytes: 0, at: 0 },
    adapt: newAdapt(bestLevel(usePrefs.getState().quality, peers.size + 1)),
    reports: new Map(),
    heard: { got: 0, lost: 0 },
  }
  peers.set(userId, p)
  setView((v) => ({ peers: { ...v.peers, [userId]: { state: 'connecting', audio: new MediaStream(), camera: new MediaStream(), screen: new MediaStream(), health: 'good' } } }))

  pc.onicecandidate = (e) => e.candidate && signal(p, { type: 'ice', candidate: e.candidate.toJSON() })
  pc.oniceconnectionstatechange = () => onIceState(p)
  // If nothing has connected after a while, the network is probably blocking calls.
  p.retryTimer = window.setTimeout(() => !p.everConnected && giveUp(p), 20_000)

  if (offerer) {
    p.lanes = { mic: pc.addTransceiver('audio'), camera: pc.addTransceiver('video'), screen: pc.addTransceiver('video') }
    setUpLanes(p)
      .then(() => offer(p))
      .catch((e) => console.warn('Could not start a connection:', e))
  }
  fitCapture()
  return p
}

async function setUpLanes(p: Peer) {
  const { mic, camera, screen } = p.lanes!
  for (const lane of [mic, camera, screen]) lane.direction = 'sendrecv'
  preferHardwareVideo(camera)
  patchPeer(p.userId, { audio: new MediaStream([mic.receiver.track]), camera: new MediaStream([camera.receiver.track]), screen: new MediaStream([screen.receiver.track]) })
  const v = view()
  await mic.sender.replaceTrack(micTrack)
  await camera.sender.replaceTrack(v.camera?.getVideoTracks()[0] ?? null)
  await screen.sender.replaceTrack(v.screen?.getVideoTracks()[0] ?? null)
}

/** Macs have a video chip for H.264, which saves battery and heat compared with VP8 or VP9. */
function preferHardwareVideo(lane: RTCRtpTransceiver) {
  try {
    const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs
    if (!codecs || !lane.setCodecPreferences) return
    const rank = (c: { mimeType: string }) => (/h264/i.test(c.mimeType) ? 0 : /vp8/i.test(c.mimeType) ? 1 : 2)
    lane.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)))
  } catch {
    // Only a preference: the browser's own order works too.
  }
}

const signal = (p: Peer, data: SignalData) => socket?.emit('call:signal', { to: p.userId, toSid: p.sid, data })

async function offer(p: Peer, iceRestart = false) {
  await p.pc.setLocalDescription(await p.pc.createOffer({ iceRestart }))
  if (p.pc.localDescription) signal(p, { type: 'offer', sdp: p.pc.localDescription.sdp })
}

/** Signals from one person are handled strictly in order. */
const queues = new WeakMap<Peer, Promise<void>>()

export function onSignal(e: Parameters<ServerEvents['call:signal']>[0]) {
  const v = view()
  if (v.channelId !== e.channelId || v.status === 'idle') return
  if (v.status === 'joining') return void earlySignals.push(e)
  if (e.toSid !== mySid) return
  let p = peers.get(e.from)
  if (!p || p.sid !== e.fromSid) {
    const known = useStore.getState().calls[e.channelId]?.participants.some((x) => x.userId === e.from)
    if (e.data.type !== 'offer' || !known) return
    p = createPeer(e.from, e.fromSid, false)
  }
  const peer = p
  queues.set(
    peer,
    (queues.get(peer) ?? Promise.resolve()).then(() => handle(peer, e.data)).catch((err) => console.warn('Call setup step failed:', err)),
  )
}

async function handle(p: Peer, data: SignalData) {
  const { pc } = p
  if (pc.signalingState === 'closed') return
  switch (data.type) {
    case 'offer': {
      await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp })
      if (!p.lanes) {
        const [mic, camera, screen] = pc.getTransceivers()
        p.lanes = { mic, camera, screen }
        await setUpLanes(p)
      }
      await flushIce(p)
      await pc.setLocalDescription(await pc.createAnswer())
      if (pc.localDescription) signal(p, { type: 'answer', sdp: pc.localDescription.sdp })
      break
    }
    case 'answer':
      if (pc.signalingState !== 'have-local-offer') return
      await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp })
      await flushIce(p)
      break
    case 'ice':
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate as RTCIceCandidateInit).catch(() => {})
      else p.waitingIce.push(data.candidate as RTCIceCandidateInit)
      break
    case 'restart':
      if (p.offerer) await offer(p, true)
      break
    case 'want-video':
      p.wantsVideo = data.want
      await applyLevel(p)
  }
}

async function flushIce(p: Peer) {
  for (const c of p.waitingIce.splice(0)) await p.pc.addIceCandidate(c).catch(() => {})
}

const restart = (p: Peer) => (p.offerer ? void offer(p, true).catch(() => {}) : signal(p, { type: 'restart' }))

function onIceState(p: Peer) {
  if (peers.get(p.userId) !== p) return
  switch (p.pc.iceConnectionState) {
    case 'connected':
    case 'completed':
      clearTimeout(p.retryTimer)
      if (!p.everConnected) {
        stopRinging()
        playJoin()
        if (document.hidden && !inPictureInPicture()) signal(p, { type: 'want-video', want: false })
      }
      p.everConnected = true
      patchPeer(p.userId, { state: 'connected' })
      void applyLevel(p)
      break
    case 'disconnected':
    case 'failed':
      patchPeer(p.userId, { state: p.everConnected ? 'reconnecting' : 'connecting' })
      if (!p.everConnected && p.pc.iceConnectionState === 'failed') return giveUp(p)
      clearTimeout(p.retryTimer)
      p.startedAt = Date.now()
      retry(p, p.pc.iceConnectionState === 'failed' ? 0 : 3000)
  }
}

/** Looks for a new route (for example after changing Wi-Fi), for up to 40 seconds. */
function retry(p: Peer, delay: number) {
  p.retryTimer = window.setTimeout(() => {
    if (peers.get(p.userId) !== p || ['connected', 'completed'].includes(p.pc.iceConnectionState)) return
    if (Date.now() - p.startedAt > 40_000) return giveUp(p)
    if (socket?.connected) restart(p)
    retry(p, 6000)
  }, delay)
}

function giveUp(p: Peer) {
  if (peers.get(p.userId) !== p || view().peers[p.userId]?.state === 'failed') return
  patchPeer(p.userId, { state: 'failed' })
  stopRinging()
}

/** The "Try again" button on a failed connection. */
export function retryPeer(userId: number) {
  const p = peers.get(userId)
  if (!p) return
  patchPeer(userId, { state: 'connecting' })
  p.startedAt = Date.now()
  clearTimeout(p.retryTimer)
  retry(p, 0)
}

function closePeer(p: Peer) {
  clearTimeout(p.retryTimer)
  p.pc.onicecandidate = p.pc.oniceconnectionstatechange = null
  p.pc.close()
  peers.delete(p.userId)
  setView((v) => {
    const { [p.userId]: _gone, ...rest } = v.peers
    const { [p.userId]: _quiet, ...speaking } = v.speaking
    return { peers: rest, speaking }
  })
}

// ---- Events from the server ----

export function onCallState(state: CallState) {
  const v = view()
  if (v.channelId !== state.channelId || v.status === 'idle' || v.status === 'joining') return
  const mine = state.participants.find((p) => p.userId === me())
  if (!mine || mine.sid !== mySid) return
  for (const p of [...peers.values()]) {
    const now = state.participants.find((x) => x.userId === p.userId)
    if (!now || now.sid !== p.sid) {
      closePeer(p)
      if (!now) playLeave()
    }
  }
  if (!state.ringing.length && !peers.size) stopRinging()
  fitCapture()
}

export function onCallEnd(channelId: number, reason: 'ended' | 'declined' | 'no-answer') {
  if (view().channelId !== channelId || view().status === 'idle') return
  if (reason === 'declined') toast('They can’t talk right now.')
  if (reason === 'no-answer') toast('No answer.')
  leave(false)
}

export function onRemoved({ channelId, reason }: { channelId: number; reason: 'moved' | 'kicked' | 'lost' }) {
  if (view().channelId !== channelId) return
  toast(reason === 'moved' ? 'You joined this call from another tab.' : reason === 'kicked' ? 'You were removed from the call.' : 'The call ended.')
  leave(false)
}

/** The live connection came back. Sound kept flowing directly between browsers meanwhile. */
export function onLiveAgain() {
  const { channelId, status } = view()
  if (channelId === null || status === 'joining' || status === 'idle') return
  socket?.emit('call:resume', { channelId, sid: mySid }, (res) => {
    if (view().channelId !== channelId) return
    if (!res.ok) {
      const inSpace = useStore.getState().spaces.some((s) => s.channels.some((c) => c.id === channelId))
      const hadCamera = !!view().camera
      leave(false)
      if (inSpace) void join(channelId, { camera: hadCamera })
      else toast('You were offline for a while, so the call ended.')
      return
    }
    setView({ status: 'active' })
    useStore.setState((s) => ({ calls: { ...s.calls, [channelId]: res.data.call } }))
    onCallState(res.data.call)
    socket?.emit('call:update', { muted: view().muted, camera: !!view().camera, screen: !!view().screen })
    for (const p of peers.values()) if (!['connected', 'completed'].includes(p.pc.iceConnectionState)) restart(p)
  })
}
useStore.subscribe((s, prev) => {
  if (s.live !== prev.live && s.live !== 'online' && view().status === 'active') setView({ status: 'reconnecting' })
})

// ---- Quality ----

let captureKey = ''
/** Matches the camera's picture size to the number of people. */
function fitCapture() {
  const track = view().camera?.getVideoTracks()[0]
  if (!track) return
  const size = captureSize()
  const key = `${track.id}${JSON.stringify(size)}`
  if (key === captureKey) return
  captureKey = key
  track.applyConstraints(size).catch(() => {})
}

async function applyLevel(p: Peer) {
  if (!p.lanes || !p.everConnected) return
  const level = LEVELS[p.adapt.level]
  const track = p.lanes.camera.sender.track
  const captured = Math.min(track?.getSettings().height ?? 720, track?.getSettings().width ?? 720) || 720
  await setSending(p.lanes.camera.sender, {
    active: p.wantsVideo && p.adapt.level !== PAUSED,
    maxBitrate: Math.max(1, level.kbps) * 1000,
    maxFramerate: level.fps || 1,
    scaleResolutionDownBy: Math.max(1, captured / (level.height || captured)),
  })
  await setSending(p.lanes.screen.sender, { active: p.wantsVideo, maxBitrate: peers.size > 2 ? 700_000 : 1_500_000 })
  await setSending(p.lanes.mic.sender, { active: true, maxBitrate: 40_000, networkPriority: 'high', priority: 'high' })
}

async function setSending(sender: RTCRtpSender, wish: RTCRtpEncodingParameters) {
  const params = sender.getParameters()
  if (!params.encodings?.length) return
  if (Object.entries(wish).every(([k, v]) => (params.encodings[0] as any)[k] === v)) return
  Object.assign(params.encodings[0], wish)
  await sender.setParameters(params).catch(() => {})
}

async function checkStats() {
  let worst: Health = 'good'
  let paused = false
  let relayed = false
  const best = bestLevel(usePrefs.getState().quality, peers.size)
  for (const p of [...peers.values()]) {
    if (!p.everConnected) continue
    const stats = await p.pc.getStats().catch(() => null)
    if (!stats || peers.get(p.userId) !== p) continue
    const now = performance.now()
    let fresh: number | null = null
    let recent = 0
    let rtt = 0
    let available: number | null = null
    let cpuLimited = false
    const byId = new Map<string, any>()
    stats.forEach((r) => byId.set(r.id, r))
    for (const r of byId.values()) {
      if (r.type === 'remote-inbound-rtp') {
        // The browser keeps showing the last report, even long after it was made.
        const seen = p.reports.get(r.id)
        const isNew = seen?.stamp !== r.timestamp
        if (isNew) p.reports.set(r.id, { stamp: r.timestamp, at: now })
        const lost = r.fractionLost ?? 0
        if (isNew) fresh = Math.max(fresh ?? 0, lost)
        if (isNew || now - seen!.at < 9000) recent = Math.max(recent, lost)
        rtt = Math.max(rtt, (r.roundTripTime ?? 0) * 1000)
      } else if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
        if (r.availableOutgoingBitrate) available = r.availableOutgoingBitrate
        rtt = Math.max(rtt, (r.currentRoundTripTime ?? 0) * 1000)
        if (byId.get(r.localCandidateId)?.candidateType === 'relay' || byId.get(r.remoteCandidateId)?.candidateType === 'relay') relayed = true
      } else if (r.type === 'outbound-rtp' && r.kind === 'video' && r.qualityLimitationReason === 'cpu') cpuLimited = true
      else if (r.type === 'inbound-rtp' && r.kind === 'audio' && r.packetsReceived) {
        const got = r.packetsReceived - p.heard.got
        const lost = r.packetsLost - p.heard.lost
        p.heard = { got: r.packetsReceived, lost: r.packetsLost }
        if (got + lost > 0) recent = Math.max(recent, lost / (got + lost))
      }
    }
    if (view().camera && p.wantsVideo) {
      const next = adapt(p.adapt, { loss: fresh, available, cpuLimited }, best)
      const changed = next.level !== p.adapt.level
      p.adapt = next
      if (changed) await applyLevel(p)
      if (next.level === PAUSED) paused = true
    }
    const health = healthOf(recent, rtt)
    if (view().peers[p.userId]?.health !== health) patchPeer(p.userId, { health })
    if (health === 'poor' || (health === 'ok' && worst === 'good')) worst = health
  }
  const v = view()
  if (v.status !== 'idle' && (v.health !== worst || v.videoPaused !== paused || v.relayed !== relayed)) setView({ health: worst, videoPaused: paused, relayed })
}

usePrefs.subscribe((p, prev) => {
  if (view().status === 'idle') return
  if (p.micId !== prev.micId) void switchMic()
  if (p.cameraId !== prev.cameraId) void switchCamera()
  if (p.quality !== prev.quality) {
    for (const peer of peers.values()) {
      peer.adapt = newAdapt(bestLevel(p.quality, peers.size))
      void applyLevel(peer)
    }
    fitCapture()
  }
})

// ---- Who is talking ----

function checkSpeaking() {
  const now: Record<number, boolean> = {}
  const old = view().speaking
  // Easier to keep talking than to start, so the highlight doesn't flicker.
  const loud = (id: number, level: number) => level > (old[id] ? 0.012 : 0.03)
  if (meter && !view().muted && loud(me(), levelOf(meter))) now[me()] = true
  for (const p of peers.values()) {
    const level = p.lanes?.mic.receiver.getSynchronizationSources?.()[0]?.audioLevel ?? 0
    if (loud(p.userId, level)) now[p.userId] = true
  }
  const a = Object.keys(now)
  if (a.length !== Object.keys(old).length || a.some((k) => !old[Number(k)])) setView({ speaking: now })
}

// ---- Hidden tabs and picture in picture ----

type SafariVideo = HTMLVideoElement & { webkitSetPresentationMode?: (m: string) => void; webkitPresentationMode?: string; webkitSupportsPresentationMode?: (m: string) => boolean }

export const pipSupported = () => document.pictureInPictureEnabled || typeof (HTMLVideoElement.prototype as SafariVideo).webkitSetPresentationMode === 'function'
const inPictureInPicture = () => !!document.pictureInPictureElement || [...document.querySelectorAll<SafariVideo>('video')].some((v) => v.webkitPresentationMode === 'picture-in-picture')

export async function togglePictureInPicture(video: HTMLVideoElement | null) {
  const v = video as SafariVideo | null
  try {
    if (inPictureInPicture()) return exitPictureInPicture()
    if (!v || !v.videoWidth) return toast('Picture in picture needs someone’s camera or screen to be on.')
    if (v.requestPictureInPicture) await v.requestPictureInPicture()
    else v.webkitSetPresentationMode?.('picture-in-picture')
  } catch {
    toast('Picture in picture isn’t available here.', 'error')
  }
}
function exitPictureInPicture() {
  if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {})
  for (const v of document.querySelectorAll<SafariVideo>('video')) if (v.webkitPresentationMode === 'picture-in-picture') v.webkitSetPresentationMode?.('inline')
}

function updateWantVideo() {
  const want = !document.hidden || inPictureInPicture()
  for (const p of peers.values()) signal(p, { type: 'want-video', want })
}
document.addEventListener('visibilitychange', updateWantVideo)
document.addEventListener('enterpictureinpicture', updateWantVideo, true)
document.addEventListener('leavepictureinpicture', updateWantVideo, true)

window.addEventListener('pagehide', () => leave())
