// Decides how much video to send. Pure functions, so they can be tested without a call.
import type { Quality } from './prefs'

export interface Level {
  height: number
  fps: number
  kbps: number
}

/** Best first. The last step sends no video, so the voice stays clear on a very weak connection. */
export const LEVELS: Level[] = [
  { height: 720, fps: 30, kbps: 1800 },
  { height: 540, fps: 30, kbps: 1000 },
  { height: 360, fps: 24, kbps: 500 },
  { height: 270, fps: 20, kbps: 280 },
  { height: 180, fps: 15, kbps: 130 },
  { height: 0, fps: 0, kbps: 0 },
]
export const PAUSED = LEVELS.length - 1

export interface Sample {
  /** Share of our packets the other side is missing, 0–1. Null when no new report has come in. */
  loss: number | null
  /** What the browser thinks the connection can carry, in bits per second. Safari doesn't say. */
  available: number | null
  /** The computer can't keep up with encoding. */
  cpuLimited: boolean
}

export interface Adapt {
  level: number
  /** Recent average loss. Single readings jump around too much to act on. */
  loss: number
  badStreak: number
  goodStreak: number
  cpuStreak: number
  /** Extra steps down because of a slow computer. */
  cpuSteps: number
}

export const newAdapt = (level: number): Adapt => ({ level, loss: 0, badStreak: 0, goodStreak: 0, cpuStreak: 0, cpuSteps: 0 })

/** Everyone sends their video to everyone else, so more people means less for each. */
export function bestLevel(quality: Quality, others: number): number {
  const byCrowd = others <= 1 ? 0 : others === 2 ? 1 : others <= 4 ? 2 : 3
  if (quality === 'high') return Math.max(0, byCrowd - 1)
  if (quality === 'balanced') return Math.max(2, byCrowd)
  if (quality === 'saver') return Math.max(3, byCrowd)
  return byCrowd
}

/** Moves one step at a time: down quickly when things go wrong, up slowly once they stay good. */
export function adapt(a: Adapt, s: Sample, best: number): Adapt {
  const loss = s.loss === null ? a.loss : a.loss * 0.5 + s.loss * 0.5
  const next = { ...a, loss }
  next.cpuStreak = s.cpuLimited ? a.cpuStreak + 1 : 0
  if (next.cpuStreak >= 4 && a.cpuSteps < 2) {
    next.cpuSteps++
    next.cpuStreak = 0
  }
  const ceiling = Math.min(PAUSED - 1, best + next.cpuSteps)
  if (a.level < ceiling) return { ...next, level: ceiling, badStreak: 0, goodStreak: 0 }

  const need = LEVELS[a.level].kbps * 1000
  const starved = s.available !== null && a.level !== PAUSED && s.available < need * 0.5
  const bad = loss > 0.08 || starved
  // An old report must not count twice against the connection.
  next.badStreak = !bad ? 0 : s.loss === null && !starved ? a.badStreak : a.badStreak + 1
  next.goodStreak = !bad && loss < 0.03 ? a.goodStreak + 1 : 0

  // Turning video off completely takes longer, because people notice it.
  if (next.badStreak >= (a.level === PAUSED - 1 ? 5 : 2) && a.level < PAUSED) return { ...next, level: a.level + 1, badStreak: 0, goodStreak: 0 }
  if (next.goodStreak >= 5 && a.level > ceiling) {
    const up = LEVELS[a.level - 1]
    if (s.available === null || s.available > up.kbps * 1000 * 0.7) return { ...next, level: a.level - 1, badStreak: 0, goodStreak: 0 }
  }
  return next
}

export type Health = 'good' | 'ok' | 'poor'
export const healthOf = (loss: number, rttMs: number): Health => (loss > 0.08 || rttMs > 500 ? 'poor' : loss > 0.025 || rttMs > 250 ? 'ok' : 'good')
