// Short sounds made on the fly, so there are no audio files to download.
import { usePrefs } from './prefs'

let ctx: AudioContext | undefined
const getCtx = () => {
  const Ctx = window.AudioContext ?? (window as any).webkitAudioContext
  return (ctx ??= Ctx ? new Ctx() : undefined)
}
// Browsers keep audio locked until the person interacts with the page.
for (const e of ['pointerdown', 'keydown']) window.addEventListener(e, () => void getCtx()?.resume().catch(() => {}), { once: true })

function tones(notes: [freq: number, at: number, length: number][], volume = 0.08) {
  const c = getCtx()
  if (!c || c.state !== 'running') return
  for (const [freq, at, length] of notes) {
    const osc = c.createOscillator()
    const gain = c.createGain()
    const t = c.currentTime + at
    osc.type = 'triangle'
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0, t)
    gain.gain.linearRampToValueAtTime(volume, t + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length)
    osc.connect(gain).connect(c.destination)
    osc.start(t)
    osc.stop(t + length)
  }
}

export const playMessage = () => usePrefs.getState().sounds && tones([[784, 0, 0.16], [1047, 0.08, 0.22]])
export const playJoin = () => usePrefs.getState().sounds && tones([[523, 0, 0.14], [784, 0.1, 0.2]], 0.06)
export const playLeave = () => usePrefs.getState().sounds && tones([[523, 0, 0.14], [349, 0.1, 0.22]], 0.06)

let ringTimer: number | undefined
export function startRinging(kind: 'incoming' | 'outgoing') {
  stopRinging()
  const play = () =>
    kind === 'incoming'
      ? tones([[659, 0, 0.3], [784, 0.18, 0.3], [988, 0.36, 0.5], [784, 0.7, 0.4]], 0.12)
      : tones([[440, 0, 0.9], [480, 0, 0.9]], 0.03)
  play()
  ringTimer = window.setInterval(play, kind === 'incoming' ? 2200 : 3000)
}
export function stopRinging() {
  clearInterval(ringTimer)
  ringTimer = undefined
}
