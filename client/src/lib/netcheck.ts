// "Connection check": finds out which parts of Hallway this network allows, and says it plainly.
import type { IceConfig } from '../../../shared/types'
import { api } from './api'
import { callsUnavailable } from './call'
import { socket, transportName } from './socket'

export interface Check {
  id: 'live' | 'browser' | 'direct' | 'relay'
  label: string
  state: 'running' | 'good' | 'warn' | 'bad'
  detail: string
}

/** Asks for one kind of network route and reports whether any was found. */
function findRoute(ice: IceConfig, kind: 'srflx' | 'relay'): Promise<boolean> {
  return new Promise((resolve) => {
    const pc = new RTCPeerConnection({ iceServers: ice.iceServers, iceTransportPolicy: kind === 'relay' ? 'relay' : 'all' })
    const done = (ok: boolean) => {
      clearTimeout(timer)
      pc.onicecandidate = null
      pc.close()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), 8000)
    pc.onicecandidate = (e) => {
      if (e.candidate && (e.candidate.type === kind || e.candidate.candidate.includes(` typ ${kind} `))) done(true)
      else if (!e.candidate) done(false)
    }
    pc.createDataChannel('check')
    pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => done(false))
  })
}

export async function runChecks(report: (c: Check) => void) {
  report({ id: 'live', label: 'Messages', state: 'running', detail: 'Testing the live connection…' })
  if (!socket?.connected) report({ id: 'live', label: 'Messages', state: 'bad', detail: 'Hallway can’t keep a connection open. Your network may block this site, or you’re offline.' })
  else {
    const start = performance.now()
    const ok = await socket.timeout(5000).emitWithAck('latency').then(() => true, () => false)
    const ms = Math.round(performance.now() - start)
    if (!ok) report({ id: 'live', label: 'Messages', state: 'bad', detail: 'The connection is open but nothing is coming back.' })
    else if (transportName() === 'polling') report({ id: 'live', label: 'Messages', state: 'warn', detail: `Working (${ms} ms), using the slower backup method because this network blocks WebSockets.` })
    else report({ id: 'live', label: 'Messages', state: ms > 600 ? 'warn' : 'good', detail: `Working. Replies take ${ms} ms.` })
  }

  const problem = callsUnavailable()
  report({ id: 'browser', label: 'Calls in this browser', state: problem ? 'bad' : 'good', detail: problem ?? 'This browser supports voice and video calls.' })
  if (problem) return

  report({ id: 'direct', label: 'Direct calls', state: 'running', detail: 'Looking for a direct route…' })
  report({ id: 'relay', label: 'Relayed calls', state: 'running', detail: 'Testing the relay server…' })
  const ice = await api.get<IceConfig>('/ice').catch(() => null)
  if (!ice) {
    for (const [id, label] of [['direct', 'Direct calls'], ['relay', 'Relayed calls']] as const) report({ id, label, state: 'bad', detail: 'Couldn’t reach Hallway to run this test.' })
    return
  }
  const [direct, relay] = await Promise.all([findRoute(ice, 'srflx'), ice.hasTurn ? findRoute(ice, 'relay') : false])
  report({
    id: 'direct',
    label: 'Direct calls',
    state: direct ? 'good' : relay ? 'warn' : 'bad',
    detail: direct ? 'Your network allows calls to go straight to your friends.' : 'This network doesn’t let calls out directly. Calls to people on the same Wi-Fi may still work.',
  })
  report({
    id: 'relay',
    label: 'Relayed calls',
    state: relay ? 'good' : ice.hasTurn ? 'bad' : 'warn',
    detail: relay
      ? 'The relay server is reachable, so calls work even when direct ones are blocked.'
      : ice.hasTurn
        ? 'The relay server can’t be reached from here.'
        : 'This Hallway has no relay server. Calls between some networks won’t connect.',
  })
}
