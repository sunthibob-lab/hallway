import { Check, ChevronDown, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Presence, PublicUser } from '../../../shared/types'
import { errorText, fileUrl } from '../lib/api'
import { useStore } from '../lib/store'

type Tone = 'primary' | 'plain' | 'danger' | 'go' | 'ghost'
const TONES: Record<Tone, string> = {
  primary: 'bg-pencil text-on-pencil hover:brightness-110',
  plain: 'bg-raised text-chalk hover:bg-hover',
  danger: 'bg-eraser text-on-eraser hover:brightness-110',
  go: 'bg-go text-on-go hover:brightness-110',
  ghost: 'text-muted hover:bg-raised hover:text-chalk',
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone
  busy?: boolean
  small?: boolean
}
export function Button({ tone = 'plain', busy, small, className = '', children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      className={`inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${small ? 'min-h-8 px-3 py-1 text-sm' : 'min-h-10 px-4 py-2'} ${TONES[tone]} ${className}`}
    >
      {busy && <Spinner size={15} />}
      {children}
    </button>
  )
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  active?: boolean
}
export function IconButton({ label, active, className = '', children, ...rest }: IconButtonProps) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl transition-colors disabled:opacity-45 ${active ? 'bg-raised text-pencil-ink' : 'text-muted hover:bg-raised hover:text-chalk'} ${className}`}>
      {children}
    </button>
  )
}

export const Spinner = ({ size = 20 }: { size?: number }) => (
  <span role="status" aria-label="Loading" className="inline-block animate-spin rounded-full border-2 border-current border-t-transparent opacity-70" style={{ width: size, height: size }} />
)

// ---- People ----

const DOT: Record<Presence, string> = { online: 'bg-go', idle: 'bg-pencil', dnd: 'bg-eraser', offline: 'bg-faint' }

export function StatusDot({ status, size = 10 }: { status: Presence; size?: number }) {
  return (
    <span className={`relative block rounded-full ${DOT[status]}`} style={{ width: size, height: size }}>
      {/* Shapes differ too, so status doesn't depend on color alone. */}
      {status === 'dnd' && <span className="absolute inset-x-[20%] top-1/2 h-[22%] -translate-y-1/2 rounded bg-side" />}
      {status === 'idle' && <span className="absolute -left-[12%] -top-[12%] h-[68%] w-[68%] rounded-full bg-side" />}
      {status === 'offline' && <span className="absolute inset-[26%] rounded-full bg-side" />}
    </span>
  )
}

export const hueColor = (hue: number) => `hsl(${hue} 52% 70%)`

export function Avatar({ user, size = 36, status, className = '' }: { user: Pick<PublicUser, 'displayName' | 'avatar' | 'hue'> | undefined; size?: number; status?: Presence; className?: string }) {
  const name = user?.displayName ?? '?'
  return (
    <span className={`relative inline-block shrink-0 ${className}`} style={{ width: size, height: size }}>
      {user?.avatar ? (
        <img src={fileUrl(user.avatar)} alt="" width={size} height={size} loading="lazy" decoding="async" className="h-full w-full rounded-[34%] object-cover" />
      ) : (
        <span aria-hidden className="grid h-full w-full select-none place-items-center rounded-[34%] font-display font-bold text-[#1c2522]" style={{ background: hueColor(user?.hue ?? 0), fontSize: size * 0.42 }}>
          {[...name][0]?.toUpperCase()}
        </span>
      )}
      {status && (
        <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-side p-[2px]">
          <StatusDot status={status} size={Math.max(9, size * 0.27)} />
        </span>
      )}
    </span>
  )
}

export function UserAvatar({ id, size, withStatus }: { id: number; size?: number; withStatus?: boolean }) {
  const user = useStore((s) => s.users[id])
  const status = useStore((s) => s.presence[id]?.status)
  return <Avatar user={user} size={size} status={withStatus ? (status ?? 'offline') : undefined} />
}

export const Badge = ({ n, quiet }: { n: number; quiet?: boolean }) =>
  n > 0 ? <span className={`min-w-5 shrink-0 rounded-full px-1.5 text-center text-xs font-bold leading-5 tabular-nums ${quiet ? 'bg-hover text-chalk' : 'bg-pencil text-on-pencil'}`}>{n > 99 ? '99+' : n}</span> : null

// ---- Form pieces ----

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  hint?: ReactNode
  error?: string | null
}
export function Field({ label, hint, error, className = '', ...rest }: FieldProps) {
  const id = useId()
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <input id={id} {...rest} aria-invalid={!!error} aria-describedby={hint || error ? `${id}-hint` : undefined} className="field" />
      {(error || hint) && (
        <p id={`${id}-hint`} className={`mt-1 text-sm ${error ? 'text-eraser' : 'text-muted'}`}>
          {error || hint}
        </p>
      )}
    </div>
  )
}

export function Select({ label, hint, value, onChange, options, disabled }: { label: string; hint?: ReactNode; value: string; onChange: (v: string) => void; options: [value: string, text: string][]; disabled?: boolean }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="field appearance-none truncate pr-9 disabled:opacity-60">
          {options.map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </select>
        <ChevronDown size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted" />
      </div>
      {hint && <p className="mt-1 text-sm text-muted">{hint}</p>}
    </div>
  )
}

export function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <div>
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {hint && <p className="text-sm text-muted">{hint}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${checked ? 'bg-go' : 'bg-hover'}`}
      >
        <span className={`absolute left-0.5 top-0.5 grid h-5 w-5 place-items-center rounded-full bg-white text-[#1c2522] transition-transform ${checked ? 'translate-x-5' : ''}`}>{checked && <Check size={12} strokeWidth={3.5} />}</span>
      </button>
    </div>
  )
}

export const FormError = ({ children }: { children: ReactNode }) =>
  children ? (
    <p role="alert" className="rounded-xl bg-eraser/15 px-3 py-2 text-sm text-chalk">
      {children}
    </p>
  ) : null

/** Tracks "working on it" and the error of one form or action. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run, setError }
}

/** Loads something for a panel, with a way to load it again. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let live = true
    fn().then(
      (d) => live && (setData(d), setError(null)),
      (e) => live && setError(errorText(e)),
    )
    return () => void (live = false)
  }, [...deps, turn])
  return { data, error, reload: () => setTurn((t) => t + 1) }
}

// ---- Windows and menus ----

export function Dialog({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const id = useId()
  useFocusTrap(box, onClose)
  return (
    <div className="fixed inset-0 z-40 grid animate-fade place-items-center bg-black/60 p-3" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} className={`flex max-h-[92vh] w-full animate-rise flex-col overflow-hidden rounded-2xl bg-board shadow-2xl outline-none ${wide ? 'max-w-2xl' : 'max-w-md'}`}>
        <header className="flex items-center justify-between gap-3 px-5 pb-1 pt-4">
          <h2 id={id} className="text-xl">
            {title}
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={19} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-2">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>
  )
}

export function useFocusTrap(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const box = ref.current!
    const before = document.activeElement as HTMLElement | null
    if (!box.contains(before)) (box.querySelector<HTMLElement>('[autofocus],[data-autofocus]') ?? box).focus()
    const onKey = (e: KeyboardEvent) => {
      // Only the window on top reacts.
      const open = document.querySelectorAll('[aria-modal="true"]')
      if (open[open.length - 1] !== box) return
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.stopPropagation()
        close.current()
      }
      if (e.key !== 'Tab') return
      const items = [...box.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea,a[href],[tabindex="0"]')].filter((x) => x.offsetParent !== null)
      const [first, last] = [items[0], items[items.length - 1]]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      before?.focus?.()
    }
  }, [])
}

/** A small floating panel next to the button that opened it, kept inside the window. */
export function Popover({ anchor, onClose, children, side = 'below', className = '' }: { anchor: DOMRect; onClose: () => void; children: ReactNode; side?: 'below' | 'above'; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const { offsetWidth: w, offsetHeight: h } = box.current!
    const left = Math.max(8, Math.min(anchor.right - w, window.innerWidth - w - 8))
    const above = anchor.top - h - 6
    const below = anchor.bottom + 6
    const top = side === 'above' ? (above > 8 ? above : below) : below + h < window.innerHeight - 8 ? below : above
    setPos({ left, top: Math.max(8, Math.min(top, window.innerHeight - h - 8)) })
  }, [anchor, side])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onClose()
    }
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && onClose()
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])
  return createPortal(
    <div ref={box} className={`fixed z-50 rounded-2xl border border-line bg-side shadow-2xl ${className}`} style={pos ?? { left: -9999, top: 0 }}>
      {children}
    </div>,
    document.body,
  )
}

export interface MenuItem {
  label: string
  icon?: ReactNode
  danger?: boolean
  checked?: boolean
  run: () => void
}
export function Menu({ anchor, items, onClose, side }: { anchor: DOMRect; items: (MenuItem | false | null | undefined)[]; onClose: () => void; side?: 'below' | 'above' }) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    list.current?.querySelector('button')?.focus()
    return () => before?.focus?.()
  }, [])
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...list.current!.querySelectorAll('button')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].focus()
  }
  return (
    <Popover anchor={anchor} onClose={onClose} side={side} className="min-w-48 p-1.5">
      <div ref={list} role="menu" onKeyDown={move}>
        {items.map(
          (it) =>
            it && (
              <button
                key={it.label}
                role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
                aria-checked={it.checked}
                onClick={() => {
                  onClose()
                  it.run()
                }}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm hover:bg-raised focus-visible:bg-raised ${it.danger ? 'text-eraser' : ''}`}
              >
                {it.icon}
                <span className="flex-1">{it.label}</span>
                {it.checked && <Check size={15} className="text-pencil-ink" />}
              </button>
            ),
        )}
      </div>
    </Popover>
  )
}

/** Remembers which button opened a menu. */
export function useAnchor() {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  return { anchor, open: (e: React.MouseEvent) => setAnchor(e.currentTarget.getBoundingClientRect()), close: () => setAnchor(null) }
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-2 px-4 py-12 text-center">
      <h3 className="text-lg">{title}</h3>
      {children && <p className="text-muted">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
