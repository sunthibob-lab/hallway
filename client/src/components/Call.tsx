import { AudioLines, ChevronDown, Maximize2, MessageSquare, Mic, MicOff, Minimize2, MonitorUp, MonitorX, PhoneOff, PictureInPicture2, UserX, Video, VideoOff, Volume2, WifiOff } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'wouter'
import type { CallParticipant, Channel } from '../../../shared/types'
import { canShareScreen, join, leave, pipSupported, retryPeer, toggleCamera, toggleMute, togglePictureInPicture, toggleScreen, useCall } from '../lib/call'
import { nav, pathFor } from '../lib/notify'
import { usePrefs, setPrefs, type Quality } from '../lib/prefs'
import { startRinging, stopRinging } from '../lib/sound'
import { channelTitle, duration } from '../lib/format'
import { socket } from '../lib/socket'
import { findChannel, openModal, useStore } from '../lib/store'
import { useDevices } from '../lib/devices'
import { Button, IconButton, Popover, Select, Spinner, useAnchor, useFocusTrap, UserAvatar } from './ui'

// ---- Sound from other people. Lives at the top of the app, so it keeps playing while you browse. ----

export function RemoteAudio() {
  const peers = useCall((s) => s.peers)
  const needsClick = useCall((s) => s.needsClick)
  return (
    <>
      {Object.entries(peers).map(([id, p]) => (
        <AudioOut key={id} stream={p.audio} />
      ))}
      {needsClick && (
        <button onClick={() => useCall.setState({ needsClick: false })} className="fixed left-1/2 top-4 z-50 -translate-x-1/2 animate-rise rounded-full bg-pencil px-5 py-2.5 font-semibold text-on-pencil shadow-xl">
          <Volume2 size={17} className="mr-2 inline" />
          Click to hear the call
        </button>
      )}
    </>
  )
}

function AudioOut({ stream }: { stream: MediaStream }) {
  const el = useRef<HTMLAudioElement>(null)
  const needsClick = useCall((s) => s.needsClick)
  const { speakerId, volume } = usePrefs()
  useEffect(() => {
    if (needsClick) return
    el.current!.srcObject = stream
    el.current!.play().catch((e) => e.name === 'NotAllowedError' && useCall.setState({ needsClick: true }))
  }, [stream, needsClick])
  useEffect(() => {
    const a = el.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null
    a?.setSinkId?.(speakerId).catch(() => a.setSinkId?.('').catch(() => {}))
  }, [speakerId])
  useEffect(() => void (el.current!.volume = volume), [volume])
  return <audio ref={el} autoPlay />
}

// ---- Tiles ----

function VideoOut({ stream, contain, mirror, main }: { stream: MediaStream; contain?: boolean; mirror?: boolean; main?: boolean }) {
  const el = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    el.current!.srcObject = stream
    void el.current!.play().catch(() => {})
  }, [stream])
  return <video ref={el} data-main={main || undefined} autoPlay playsInline muted className={`absolute inset-0 h-full w-full ${contain ? 'bg-black object-contain' : 'object-cover'} ${mirror ? '-scale-x-100' : ''}`} />
}

interface TileInfo {
  key: string
  p: CallParticipant
  screen: boolean
}

function Tile({ t, big, onPick, main, canKick }: { t: TileInfo; big?: boolean; onPick?: () => void; main?: boolean; canKick?: boolean }) {
  const { userId } = t.p
  const me = useStore((s) => s.me.id)
  const user = useStore((s) => s.users[userId])
  const mine = userId === me
  const peer = useCall((s) => s.peers[userId])
  const talking = useCall((s) => !!s.speaking[userId])
  const local = useCall((s) => (t.screen ? s.screen : s.camera))
  const muted = useCall((s) => (mine ? s.muted : t.p.muted))
  const mirror = usePrefs((s) => s.mirror)
  const stream = mine ? local : t.screen ? peer?.screen : peer?.camera
  const on = mine ? !!local : t.screen ? t.p.screen : t.p.camera
  const state = mine ? 'connected' : (peer?.state ?? 'connecting')
  const name = mine ? 'You' : (user?.displayName ?? 'Someone')
  return (
    <div onDoubleClick={onPick} className={`group/tile relative h-full min-h-0 w-full min-w-0 overflow-hidden rounded-2xl bg-raised ${talking && !t.screen ? 'ring-2 ring-pencil' : ''}`}>
      {on && stream && state !== 'failed' ? (
        <VideoOut stream={stream} contain={t.screen} mirror={mine && !t.screen && mirror} main={main} />
      ) : (
        state !== 'failed' && (
          <div className="absolute inset-0 grid place-items-center">
            <UserAvatar id={userId} size={big ? 104 : 56} />
          </div>
        )
      )}
      {state === 'failed' ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/75 p-4 text-center text-white">
          <WifiOff size={24} />
          <p className="max-w-xs text-sm">
            Couldn’t connect to {name}. One of your networks may be blocking calls, which is common at school. Messages still work.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button small tone="primary" onClick={() => retryPeer(userId)}>Try again</Button>
            <Button small onClick={() => openModal({ type: 'settings', tab: 'connection' })}>Check connection</Button>
          </div>
        </div>
      ) : (
        (state !== 'connected' || t.p.away) && (
          <div className="absolute inset-x-0 top-3 flex justify-center">
            <span className="flex items-center gap-2 rounded-full bg-black/65 px-3 py-1 text-sm text-white">
              <Spinner size={13} /> {state === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
            </span>
          </div>
        )
      )}
      <div className="absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg bg-black/60 px-2 py-1 text-sm text-white">
        {!t.screen && muted && <MicOff size={14} className="shrink-0 text-[#f5a09c]" aria-label="Muted" />}
        {t.screen && <MonitorUp size={14} className="shrink-0" />}
        <span className="truncate">{t.screen ? `${name === 'You' ? 'Your' : `${name}’s`} screen` : name}</span>
        {peer && peer.health === 'poor' && state === 'connected' && <span title="Weak connection"><WifiOff size={13} className="shrink-0 text-[#f7be44]" aria-label="Weak connection" /></span>}
      </div>
      {canKick && !mine && (
        <button aria-label={`Remove ${name} from the room`} title="Remove from the room" onClick={() => socket?.emit('call:kick', { userId })} className="absolute right-2 top-2 hidden rounded-lg bg-black/60 p-1.5 text-white hover:bg-black/80 group-hover/tile:block">
          <UserX size={15} />
        </button>
      )}
    </div>
  )
}

function Clock({ since }: { since: string }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  return <span className="tabular-nums">{duration((Date.now() - Date.parse(since)) / 1000)}</span>
}

function useIsFullscreen() {
  const now = () => !!(document.fullscreenElement ?? (document as any).webkitFullscreenElement)
  const [on, setOn] = useState(now)
  useEffect(() => {
    const f = () => setOn(now())
    document.addEventListener('fullscreenchange', f)
    document.addEventListener('webkitfullscreenchange', f)
    return () => {
      document.removeEventListener('fullscreenchange', f)
      document.removeEventListener('webkitfullscreenchange', f)
    }
  }, [])
  return on
}

// ---- The call itself ----

export function CallStage({ channel, chatOpen, onToggleChat, isStaff, canVideo }: { channel: Channel; chatOpen?: boolean; onToggleChat?: () => void; isStaff?: boolean; canVideo: boolean }) {
  const call = useStore((s) => s.calls[channel.id])
  const me = useStore((s) => s.me.id)
  const users = useStore((s) => s.users)
  const { screenShare } = useStore((s) => s.config)
  const v = useCall()
  const box = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const [quiet, setQuiet] = useState(false)
  const full = useIsFullscreen()
  const devices = useAnchor()

  // The controls fade away during a video call when the mouse rests.
  const timer = useRef<number | undefined>(undefined)
  const wake = () => {
    setQuiet(false)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setQuiet(true), 3500)
  }
  useEffect(() => {
    wake()
    return () => clearTimeout(timer.current)
  }, [])

  const people = call?.participants ?? []
  const tiles: TileInfo[] = useMemo(
    () => [...people.filter((p) => p.screen).map((p) => ({ key: `s${p.userId}`, p, screen: true })), ...people.map((p) => ({ key: `c${p.userId}`, p, screen: false }))],
    [people],
  )
  const others = people.filter((p) => p.userId !== me)
  const mineTile = tiles.find((t) => t.p.userId === me && !t.screen)
  const focus = tiles.find((t) => t.key === pinned) ?? tiles.find((t) => t.screen && t.p.userId !== me) ?? tiles.find((t) => t.screen)
  const faceTime = !focus && others.length === 1 && channel.kind !== 'voice'
  const anyVideo = tiles.some((t) => t.screen || t.p.camera)

  const toggleFull = () => {
    const d = document as any
    const el = box.current as any
    if (full) (d.exitFullscreen ?? d.webkitExitFullscreen)?.call(d)
    else (el.requestFullscreen ?? el.webkitRequestFullscreen)?.call(el)
  }
  const mainVideo = () => box.current?.querySelector<HTMLVideoElement>('video[data-main]') ?? box.current?.querySelector('video') ?? null
  const n = tiles.length
  const cols = n <= 1 ? 'grid-cols-1' : n === 2 ? 'grid-cols-1 sm:grid-cols-2' : n <= 4 ? 'grid-cols-2' : n <= 9 ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-3 sm:grid-cols-4'

  const waiting = v.status === 'joining' ? 'Starting…' : others.length === 0 && call?.ringing.length ? `Calling ${call.ringing.map((id) => users[id]?.displayName).join(', ')}…` : null

  return (
    <div ref={box} onPointerMove={wake} onFocus={wake} data-testid="call-stage" className="relative flex h-full min-h-0 flex-col bg-wall">
      <div className="min-h-0 flex-1 p-2 sm:p-3">
        {v.status === 'joining' || !tiles.length ? (
          <div className="grid h-full place-items-center text-muted"><Spinner size={28} /></div>
        ) : faceTime ? (
          <div className="relative h-full">
            <Tile t={tiles.find((t) => t.p.userId !== me)!} big main />
            {mineTile && (
              <div className={`absolute right-3 top-3 aspect-video w-[24%] min-w-28 max-w-60 rounded-2xl shadow-2xl ${v.camera ? '' : 'max-w-32'}`}>
                <Tile t={mineTile} />
              </div>
            )}
          </div>
        ) : focus ? (
          <div className="flex h-full flex-col gap-2">
            <div className="min-h-0 flex-1"><Tile t={focus} big main onPick={() => setPinned(null)} /></div>
            <div className="flex h-24 shrink-0 justify-center gap-2 overflow-x-auto">
              {tiles.filter((t) => t !== focus).map((t) => (
                <div key={t.key} className="aspect-video h-full shrink-0"><Tile t={t} onPick={() => setPinned(t.key)} canKick={isStaff} /></div>
              ))}
            </div>
          </div>
        ) : (
          <div className={`grid h-full auto-rows-fr gap-2 ${cols}`}>
            {tiles.map((t, i) => <Tile key={t.key} t={t} big={n <= 2} main={i === (t.p.userId === me ? -1 : 0)} onPick={() => setPinned(t.key)} canKick={isStaff} />)}
          </div>
        )}
      </div>

      {waiting && <p role="status" className="pointer-events-none absolute inset-x-0 top-6 text-center text-lg font-medium">{waiting}</p>}
      {v.videoPaused && <Notice>Your video is paused to keep the sound clear. It comes back when your connection improves.</Notice>}
      {v.status === 'reconnecting' && <Notice>You’re offline. Trying to get back into the call…</Notice>}

      <div className={`flex shrink-0 flex-wrap items-center justify-center gap-2 px-3 pb-3 transition-opacity duration-300 ${quiet && full && anyVideo ? 'opacity-0' : ''}`}>
        <span className="mr-1 hidden min-w-20 items-center gap-2 text-sm text-muted md:flex">
          <Signal /> {call && !waiting && <Clock since={call.startedAt} />}
        </span>
        <Round label={!v.hasMic ? 'Turn on microphone' : v.muted ? 'Unmute' : 'Mute'} off={v.muted} onClick={toggleMute}>{v.muted ? <MicOff size={20} /> : <Mic size={20} />}</Round>
        {canVideo && <Round label={v.camera ? 'Turn camera off' : 'Turn camera on'} off={!v.camera} disabled={v.busy} onClick={() => void toggleCamera()}>{v.camera ? <Video size={20} /> : <VideoOff size={20} />}</Round>}
        <Round label="Devices and quality" onClick={devices.open}><ChevronDown size={20} className="rotate-180" /></Round>
        {canVideo && screenShare && canShareScreen() && <Round label={v.screen ? 'Stop sharing your screen' : 'Share your screen'} on={!!v.screen} onClick={() => void toggleScreen()}>{v.screen ? <MonitorX size={20} /> : <MonitorUp size={20} />}</Round>}
        {pipSupported() && anyVideo && <Round label="Picture in picture" onClick={() => void togglePictureInPicture(mainVideo())}><PictureInPicture2 size={20} /></Round>}
        {('requestFullscreen' in Element.prototype || 'webkitRequestFullscreen' in Element.prototype) && <Round label={full ? 'Leave full screen' : 'Full screen'} onClick={toggleFull}>{full ? <Minimize2 size={20} /> : <Maximize2 size={20} />}</Round>}
        {onToggleChat && !full && <Round label={chatOpen ? 'Hide chat' : 'Show chat'} on={chatOpen} onClick={onToggleChat}><MessageSquare size={20} /></Round>}
        <button aria-label="Leave call" title="Leave call" onClick={() => leave()} className="grid h-11 w-16 place-items-center rounded-2xl bg-eraser text-on-eraser hover:brightness-110">
          <PhoneOff size={21} />
        </button>
      </div>
      {devices.anchor && (
        <Popover anchor={devices.anchor} side="above" onClose={devices.close} className="w-80 p-4">
          <DeviceSettings />
        </Popover>
      )}
    </div>
  )
}

const Notice = ({ children }: { children: React.ReactNode }) => <p role="status" className="mx-3 mb-2 rounded-xl bg-pencil/15 px-4 py-2 text-center text-sm">{children}</p>

function Round({ label, off, on, children, ...rest }: { label: string; off?: boolean; on?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button aria-label={label} title={label} {...rest} className={`grid h-11 w-11 place-items-center rounded-2xl transition-colors disabled:opacity-50 ${on ? 'bg-pencil text-on-pencil' : off ? 'bg-raised text-eraser hover:bg-hover' : 'bg-raised text-chalk hover:bg-hover'}`}>
      {children}
    </button>
  )
}

export function Signal() {
  const { health, relayed, status, peers } = useCall()
  const states = Object.values(peers).map((p) => p.state)
  const connecting = status !== 'active' || (states.length > 0 && states.every((s) => s !== 'connected'))
  const bars = connecting ? 0 : health === 'good' ? 3 : health === 'ok' ? 2 : 1
  const text = connecting ? 'Connecting' : `${{ good: 'Good', ok: 'Fair', poor: 'Weak' }[health]} connection${relayed ? ', through the relay server' : ''}`
  return (
    <span role="img" aria-label={text} title={text} className="flex h-3.5 items-end gap-[2px]">
      {[1, 2, 3].map((n) => <span key={n} style={{ height: `${n * 33}%` }} className={`w-1 rounded-sm ${n <= bars ? (bars === 3 ? 'bg-go' : bars === 2 ? 'bg-pencil' : 'bg-eraser') : 'bg-hover'}`} />)}
    </span>
  )
}

export function DeviceSettings() {
  const prefs = usePrefs()
  const { mics, cameras, speakers, canPickSpeaker } = useDevices()
  const options = (list: MediaDeviceInfo[], what: string): [string, string][] => [['', 'System default'], ...list.filter((d) => d.deviceId && d.deviceId !== 'default').map((d, i): [string, string] => [d.deviceId, d.label || `${what} ${i + 1}`])]
  return (
    <div className="space-y-3">
      <Select label="Microphone" value={prefs.micId} onChange={(micId) => setPrefs({ micId })} options={options(mics, 'Microphone')} />
      <Select label="Speaker" value={canPickSpeaker ? prefs.speakerId : ''} disabled={!canPickSpeaker} onChange={(speakerId) => setPrefs({ speakerId })} options={options(canPickSpeaker ? speakers : [], 'Speaker')} hint={canPickSpeaker ? undefined : 'This browser uses the speaker chosen in the Mac’s Sound menu.'} />
      <Select label="Camera" value={prefs.cameraId} onChange={(cameraId) => setPrefs({ cameraId })} options={options(cameras, 'Camera')} />
      <Select
        label="Video quality"
        value={prefs.quality}
        onChange={(q) => setPrefs({ quality: q as Quality })}
        options={[['auto', 'Automatic'], ['high', 'Sharper picture'], ['balanced', 'Balanced'], ['saver', 'Save data and battery']]}
        hint="Quality always drops by itself when the connection is weak."
      />
    </div>
  )
}

/** What a voice room shows before you walk in. */
export function VoiceLobby({ channel, blockedReason, canVideo }: { channel: Channel; blockedReason: string | null; canVideo: boolean }) {
  const call = useStore((s) => s.calls[channel.id])
  const users = useStore((s) => s.users)
  const max = useStore((s) => s.config.maxCallSize)
  const people = call?.participants ?? []
  const full = people.length >= max
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="flex max-w-md flex-col items-center gap-5 text-center">
        <div className="flex flex-wrap justify-center gap-3">
          {people.length ? people.map((p) => (
            <div key={p.userId} className="flex w-20 flex-col items-center gap-1.5">
              <UserAvatar id={p.userId} size={60} />
              <span className="w-full truncate text-sm">{users[p.userId]?.displayName}</span>
            </div>
          )) : <AudioLines size={44} className="text-faint" />}
        </div>
        <div>
          <h2 className="text-2xl">{channel.name}</h2>
          <p className="mt-1 text-muted">{people.length ? `${people.length} ${people.length === 1 ? 'person is' : 'people are'} in here now.` : 'The room is empty. Go in first and others will see you.'}</p>
        </div>
        {blockedReason || full ? (
          <p className="rounded-xl bg-raised px-4 py-2.5 text-sm text-muted">{blockedReason ?? `This room is full (${max} people).`}</p>
        ) : (
          <div className="flex flex-wrap justify-center gap-2">
            <Button tone="primary" onClick={() => join(channel.id)}><Mic size={17} /> Join with voice</Button>
            {canVideo && <Button onClick={() => join(channel.id, { camera: true })}><Video size={17} /> Join with video</Button>}
          </div>
        )}
      </div>
    </div>
  )
}

/** Small call controls in the sidebar while you look at something else. */
export function CallDock() {
  const v = useCall()
  const [here] = useLocation()
  const navOpen = useStore((s) => s.navOpen && window.innerWidth < 768)
  const title = useStore((s) => {
    const c = findChannel(s, v.channelId)
    if (!c) return 'Call'
    const space = s.spaces.find((x) => x.id === c.spaceId)
    return space ? `${c.name} · ${space.name}` : channelTitle(c, s.users, s.me.id)
  })
  const call = useStore((s) => (v.channelId === null ? undefined : s.calls[v.channelId]))
  if (v.status === 'idle' || v.channelId === null) return null
  const path = pathFor(v.channelId)
  // Looking at the call already: its own controls are on screen. (On a phone the sidebar covers it.)
  if (here === path && !navOpen) return null
  return (
    <div data-testid="call-dock" className="mx-2 mb-2 rounded-2xl bg-raised p-2">
      <button onClick={() => (nav.go(path), useStore.setState({ navOpen: false }))} className="mb-1.5 flex w-full items-center gap-2.5 rounded-lg px-1.5 py-0.5 text-left hover:text-pencil-ink">
        <Signal />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{title}</span>
          <span className="block text-xs text-muted">{v.status === 'joining' ? 'Connecting…' : v.status === 'reconnecting' ? 'Reconnecting…' : call?.ringing.length && call.participants.length < 2 ? 'Calling…' : call ? <Clock since={call.startedAt} /> : null}{' · Go back to call'}</span>
        </span>
      </button>
      <div className="flex gap-1">
        <IconButton label={v.muted ? 'Unmute' : 'Mute'} onClick={toggleMute} className={`flex-1 bg-board ${v.muted ? '!text-eraser' : ''}`}>{v.muted ? <MicOff size={17} /> : <Mic size={17} />}</IconButton>
        <IconButton label={v.camera ? 'Turn camera off' : 'Turn camera on'} disabled={v.busy} onClick={() => void toggleCamera()} className="flex-1 bg-board">{v.camera ? <Video size={17} /> : <VideoOff size={17} />}</IconButton>
        <IconButton label="Leave call" onClick={() => leave()} className="flex-1 !bg-eraser !text-on-eraser"><PhoneOff size={17} /></IconButton>
      </div>
    </div>
  )
}

export function IncomingCall() {
  const ring = useStore((s) => s.ring)
  return ring ? <Ringing key={ring.channelId} ring={ring} /> : null
}

function Ringing({ ring }: { ring: NonNullable<ReturnType<typeof useStore.getState>['ring']> }) {
  const box = useRef<HTMLDivElement>(null)
  const dnd = useStore((s) => s.me.statusPref === 'dnd')
  const group = useStore((s) => {
    const c = findChannel(s, ring.channelId)
    return c?.kind === 'group_dm' ? channelTitle(c, s.users, s.me.id) : null
  })
  const busy = useCall((s) => s.status !== 'idle')
  const decline = () => {
    socket?.emit('call:decline', { channelId: ring.channelId })
    useStore.setState({ ring: null })
    stopRinging()
  }
  const answer = (camera: boolean) => {
    useStore.setState({ ring: null, navOpen: false })
    stopRinging()
    nav.go(pathFor(ring.channelId))
    void join(ring.channelId, { camera, ring: false })
  }
  useFocusTrap(box, decline)
  useEffect(() => {
    if (!dnd) startRinging('incoming')
    return stopRinging
  }, [])
  return (
    <div className={`fixed z-[60] ${dnd ? 'right-3 top-3' : 'inset-0 grid place-items-center bg-black/60 p-3'}`}>
      <div ref={box} role="alertdialog" aria-modal={!dnd} aria-label={`${ring.from.displayName} is calling`} tabIndex={-1} className="flex w-[340px] max-w-full animate-rise flex-col items-center gap-4 rounded-3xl bg-board p-6 text-center shadow-2xl outline-none">
        <UserAvatar id={ring.from.id} size={dnd ? 56 : 96} />
        <div>
          <h2 className="text-2xl">{ring.from.displayName}</h2>
          <p className="text-muted">{ring.video ? 'Video call' : 'Voice call'}{group && ` in ${group}`}</p>
          {busy && <p className="mt-1 text-sm text-muted">Answering ends your current call.</p>}
        </div>
        <div className="grid w-full grid-cols-2 gap-2">
          <Button tone="go" data-autofocus onClick={() => answer(ring.video)} className={ring.video ? '' : 'col-span-2'}>{ring.video ? <><Video size={18} /> Answer</> : <><Mic size={18} /> Answer</>}</Button>
          {ring.video && <Button className="whitespace-nowrap !px-2" onClick={() => answer(false)}><Mic size={18} /> Voice only</Button>}
          <Button tone="danger" className="col-span-2" onClick={decline}><PhoneOff size={18} /> Decline</Button>
        </div>
      </div>
    </div>
  )
}
