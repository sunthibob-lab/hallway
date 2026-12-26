import { useEffect, useState } from 'react'
import { useStore } from './store'

let censor: ((s: string) => string) | undefined
const waiting = new Set<() => void>()

async function loadFilter() {
  const { RegExpMatcher, TextCensor, englishDataset, englishRecommendedTransformers, asteriskCensorStrategy } = await import('obscenity')
  const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers })
  const c = new TextCensor().setStrategy(asteriskCensorStrategy())
  censor = (s) => c.applyTo(s, matcher.getAllMatches(s))
  waiting.forEach((fn) => fn())
  waiting.clear()
}
let loading: Promise<void> | undefined

/** Covers strong language with asterisks, if the person has the filter on. */
export function useFilter(): (s: string) => string {
  const on = useStore((s) => s.me.settings.filterLanguage)
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!on || censor) return
    const fn = () => redraw((n) => n + 1)
    waiting.add(fn)
    loading ??= loadFilter().catch(() => void (loading = undefined))
    return () => void waiting.delete(fn)
  }, [on])
  return on && censor ? censor : (s) => s
}

/** Spots contact details before they go to a group, so nobody shares them by accident. */
export function personalDetail(s: string): string | null {
  if (/(?:\+?\d[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]?\d{4}\b/.test(s) || /\b\+?\d{10,12}\b/.test(s)) return 'a phone number'
  if (/\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/i.test(s)) return 'an email address'
  if (/\b\d{1,5}\s+(?:[A-Z][a-z]+\s+){1,3}(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|boulevard|blvd|court|ct|way)\b/i.test(s)) return 'a home address'
  if (/\bmy\s+(?:password|passcode|pin)\s+(?:is|=|:)/i.test(s)) return 'a password'
  return null
}
