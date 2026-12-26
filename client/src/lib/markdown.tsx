// Turns message text into React elements. Never touches HTML, so messages can't inject code.
import type { ReactNode } from 'react'
import type { PublicUser } from '../../../shared/types'
import { openModal, useStore } from './store'

const PATTERN =
  /(```[\s\S]+?```)|(`[^`\n]+`)|(\*\*[^\n]+?\*\*)|(~~[^\n]+?~~)|(\*[^\s*](?:[^*\n]*[^\s*])?\*(?![\w*])|_[^\s_](?:[^_\n]*[^\s_])?_(?!\w))|(https?:\/\/[^\s<>"']+)|(@[a-z0-9_.]{3,20})/gi

// Checked by hand because Safari before 16.4 can't read "lookbehind" patterns.
const startsMidWord = (s: string, at: number) => at > 0 && /[\w@*]/.test(s[at - 1])

function Mention({ user, isMe }: { user: PublicUser; isMe: boolean }) {
  return (
    <button onClick={() => openModal({ type: 'profile', userId: user.id })} className={`rounded px-1 font-medium ${isMe ? 'bg-pencil text-on-pencil' : 'bg-pencil/15 text-pencil-ink hover:bg-pencil/25'}`}>
      @{user.displayName}
    </button>
  )
}

export function renderText(text: string, mentions: number[], filter: (s: string) => string): ReactNode[] {
  const { users, me } = useStore.getState()
  const people = new Map(mentions.map((id) => [users[id]?.username, users[id]]))
  let key = 0

  const walk = (s: string): ReactNode[] => {
    const out: ReactNode[] = []
    let last = 0
    for (const m of s.matchAll(PATTERN)) {
      const [whole, block, code, bold, strike, italic, link, at] = m
      if ((italic || at) && startsMidWord(s, m.index)) continue
      let node: ReactNode
      let end = m.index + whole.length
      if (block) node = <pre key={key++} className="my-1 overflow-x-auto rounded-xl bg-wall p-3 font-mono text-[13px] leading-relaxed" style={{ whiteSpace: 'pre' }}>{block.slice(3, -3).replace(/^\w*\n/, '').replace(/\n$/, '')}</pre>
      else if (code) node = <code key={key++} className="rounded bg-wall px-1 py-0.5 font-mono text-[0.88em]">{code.slice(1, -1)}</code>
      else if (bold) node = <strong key={key++}>{walk(bold.slice(2, -2))}</strong>
      else if (strike) node = <s key={key++}>{walk(strike.slice(2, -2))}</s>
      else if (italic) node = <em key={key++}>{walk(italic.slice(1, -1))}</em>
      else if (link) {
        const url = link.replace(/[.,!?;:]+$|\)+$/g, (t) => (t.startsWith(')') && link.includes('(') ? t : ''))
        end = m.index + url.length
        node = <a key={key++} href={url} target="_blank" rel="noopener noreferrer nofollow" className="text-pencil-ink underline decoration-pencil/40 underline-offset-2 hover:decoration-pencil">{url}</a>
      } else {
        const name = at.slice(1).toLowerCase()
        const user = people.get(name) ?? people.get(name.replace(/\.+$/, ''))
        if (!user) continue
        end = m.index + 1 + user.username.length
        node = <Mention key={key++} user={user} isMe={user.id === me.id} />
      }
      if (m.index > last) out.push(filter(s.slice(last, m.index)))
      out.push(node)
      last = end
    }
    if (last < s.length) out.push(filter(s.slice(last)))
    return out
  }
  return walk(text)
}
