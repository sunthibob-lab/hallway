// Choices that belong to this browser, not to the account.
import { create } from 'zustand'

export type Quality = 'auto' | 'high' | 'balanced' | 'saver'

export interface Prefs {
  theme: 'dark' | 'light'
  sounds: boolean
  desktop: boolean
  micId: string
  cameraId: string
  speakerId: string
  volume: number
  quality: Quality
  mirror: boolean
}

const DEFAULTS: Prefs = { theme: 'dark', sounds: true, desktop: false, micId: '', cameraId: '', speakerId: '', volume: 1, quality: 'auto', mirror: true }
const KEY = 'hallway.prefs'

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

export const usePrefs = create<Prefs>(load)

export function setPrefs(change: Partial<Prefs>) {
  usePrefs.setState(change)
  try {
    localStorage.setItem(KEY, JSON.stringify(usePrefs.getState()))
  } catch {
    // Private windows may refuse storage. The choice still applies until the tab closes.
  }
}

const applyTheme = (p: Prefs) => {
  document.documentElement.dataset.theme = p.theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p.theme === 'dark' ? '#111715' : '#cdd8d2')
}
applyTheme(usePrefs.getState())
usePrefs.subscribe(applyTheme)
