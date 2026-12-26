import { useMemo, useState } from 'react'
import { ALL_EMOJI, EMOJI } from '../lib/emoji'
import { Popover } from './ui'

const RECENT = 'hallway.emoji'
const recent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? '[]')
  } catch {
    return []
  }
}

export function EmojiPicker({ anchor, onPick, onClose, side }: { anchor: DOMRect; onPick: (emoji: string) => void; onClose: () => void; side?: 'below' | 'above' }) {
  const [q, setQ] = useState('')
  const [last] = useState(recent)
  const found = useMemo(() => (q.trim() ? ALL_EMOJI.filter((e) => q.toLowerCase().trim().split(/\s+/).every((w) => e.words.includes(w))) : null), [q])
  const pick = (e: string) => {
    try {
      localStorage.setItem(RECENT, JSON.stringify([e, ...last.filter((x) => x !== e)].slice(0, 16)))
    } catch {
      // Not remembering recent emoji is fine.
    }
    onPick(e)
    onClose()
  }
  const grid = (list: { char: string; words: string }[]) => (
    <div className="grid grid-cols-8">
      {list.map((e) => (
        <button key={e.char} title={e.words.split(' ').slice(0, 2).join(' ')} aria-label={e.words} onClick={() => pick(e.char)} className="grid h-9 w-9 place-items-center rounded-lg text-[22px] leading-none hover:bg-raised">
          {e.char}
        </button>
      ))}
    </div>
  )
  return (
    <Popover anchor={anchor} onClose={onClose} side={side} className="w-[312px] p-2.5">
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && found?.[0] && pick(found[0].char)} placeholder="Search emoji" aria-label="Search emoji" className="field mb-2 py-1.5 text-sm" />
      <div className="h-64 overflow-y-auto">
        {found ? (
          found.length ? grid(found) : <p className="p-4 text-center text-sm text-muted">Nothing matches “{q}”.</p>
        ) : (
          <>
            {last.length > 0 && (
              <>
                <h4 className="px-1 pb-1 text-xs font-semibold text-muted">Recent</h4>
                {grid(last.map((char) => ({ char, words: ALL_EMOJI.find((e) => e.char === char)?.words ?? char })))}
              </>
            )}
            {EMOJI.map(([group, list]) => (
              <section key={group}>
                <h4 className="px-1 pb-1 pt-2 text-xs font-semibold text-muted">{group}</h4>
                {grid(list)}
              </section>
            ))}
          </>
        )}
      </div>
    </Popover>
  )
}
