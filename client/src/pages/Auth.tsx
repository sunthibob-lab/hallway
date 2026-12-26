import { useState } from 'react'
import { Link } from 'wouter'
import { api } from '../lib/api'
import { connect } from '../lib/socket'
import { useStore } from '../lib/store'
import { Button, Field, FormError, Select, useAction } from '../components/ui'
import { RecoveryKey } from '../components/RecoveryKey'

/** Opens the live connection, which then loads the app. */
export function enter() {
  useStore.setState({ phase: 'loading', notice: null })
  connect()
}

function Corridor() {
  const doors = [
    ['hsl(158 40% 62%)', 'Chem', false],
    ['hsl(42 85% 66%)', 'Friends', true],
    ['hsl(8 62% 70%)', 'Band', false],
    ['hsl(204 48% 68%)', 'Robotics', true],
  ] as const
  return (
    <div aria-hidden className="flex items-end gap-5">
      {doors.map(([color, name, lit]) => (
        <div key={name} className="relative h-36 w-[84px]" style={{ perspective: 420 }}>
          <span className="absolute inset-0 rounded-t-[40px] bg-pencil" />
          <span className="absolute inset-0 flex items-center justify-center rounded-t-[40px] font-display text-sm font-bold text-[#1c2522]" style={{ background: color, transformOrigin: 'left', transform: lit ? 'rotateY(-30deg)' : undefined }}>
            {name}
            <span className="absolute right-2.5 top-[62%] h-2.5 w-2.5 rounded-full bg-[#1c2522]/70" />
          </span>
          {lit && <span className="absolute -bottom-2 left-1 right-1 h-1 rounded bg-pencil" style={{ boxShadow: '0 2px 16px 3px rgb(var(--pencil) / .55)' }} />}
        </div>
      ))}
    </div>
  )
}

function Shell({ title, children, foot }: { title: string; children: React.ReactNode; foot: React.ReactNode }) {
  const notice = useStore((s) => s.notice)
  return (
    <div className="screen grid overflow-y-auto lg:grid-cols-[1.1fr_1fr]">
      <div className="hidden flex-col justify-between bg-wall p-12 lg:flex">
        <span className="flex items-center gap-2.5 font-display text-xl font-bold"><img src="/icon.svg" alt="" width={34} height={34} /> Hallway</span>
        <div>
          <Corridor />
          <p className="mt-12 max-w-md font-display text-[40px] font-bold leading-[1.1]">Where you talk between classes.</p>
          <p className="mt-4 max-w-md text-lg text-muted">Message, call and video call your friends from Safari or Chrome. Nothing to install.</p>
        </div>
        <p className="max-w-md text-sm text-faint">Hallway never asks for your real name, school login, phone number or email.</p>
      </div>
      <main className="flex flex-col items-center justify-center bg-board px-5 py-10">
        <div className="w-full max-w-sm">
          <span className="mb-8 flex items-center gap-2.5 font-display text-xl font-bold lg:hidden"><img src="/icon.svg" alt="" width={34} height={34} /> Hallway</span>
          <h1 className="mb-5 text-3xl">{title}</h1>
          {notice && <p role="status" className="mb-4 rounded-xl bg-raised px-3 py-2 text-sm">{notice}</p>}
          {children}
          <div className="mt-6 space-y-1.5 text-sm text-muted">{foot}</div>
        </div>
      </main>
    </div>
  )
}

const link = 'font-medium text-pencil-ink hover:underline'

export function Login() {
  const [form, setForm] = useState({ username: '', password: '' })
  const { busy, error, run } = useAction()
  const open = useStore((s) => s.config.signupsOpen)
  return (
    <Shell title="Log in" foot={<><p><Link href="/recover" className={link}>Forgot your password?</Link></p>{open && <p>New here? <Link href="/signup" className={link}>Create an account</Link></p>}</>}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), void run(async () => (await api.post('/login', form), enter())))}>
        <Field label="Username" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} required value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
        <Field label="Password" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <FormError>{error}</FormError>
        <Button type="submit" tone="primary" busy={busy} className="w-full">Log in</Button>
      </form>
    </Shell>
  )
}

const MONTHS = Array.from({ length: 12 }, (_, i): [string, string] => [String(i + 1), new Intl.DateTimeFormat(undefined, { month: 'long' }).format(new Date(2024, i, 1))])

export function SignUp() {
  const config = useStore((s) => s.config)
  const [form, setForm] = useState({ username: '', displayName: '', password: '', signupCode: '' })
  const [birth, setBirth] = useState({ month: '', year: '' })
  const [key, setKey] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  const thisYear = new Date().getFullYear()

  if (key) {
    return (
      <Shell title="Save your recovery key" foot={null}>
        <RecoveryKey value={key} onDone={enter} />
      </Shell>
    )
  }
  if (!config.signupsOpen) return <Shell title="Sign-ups are closed" foot={<Link href="/login" className={link}>Back to log in</Link>}><p className="text-muted">New accounts can’t be made right now.</p></Shell>
  return (
    <Shell title="Create an account" foot={<p>Already have one? <Link href="/login" className={link}>Log in</Link></p>}>
      <form className="space-y-4" onSubmit={(e) => {
        e.preventDefault()
        void run(async () => setKey((await api.post<{ recoveryKey: string }>('/register', { ...form, birthMonth: Number(birth.month), birthYear: Number(birth.year) })).recoveryKey))
      }}>
        {config.signupCodeRequired && <Field label="Sign-up code" required value={form.signupCode} onChange={set('signupCode')} hint="Ask the person who told you about Hallway." />}
        <Field label="Username" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={20} value={form.username} onChange={set('username')} hint="Friends add you with this. Don’t use your full name." />
        <Field label="Display name" maxLength={32} value={form.displayName} onChange={set('displayName')} placeholder="Optional" hint="A nickname works well. You can change it anytime." />
        <Field label="Password" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={set('password')} hint="At least 8 characters. Don’t reuse your school password." />
        <fieldset>
          <legend className="mb-1 text-sm font-medium">When were you born?</legend>
          <div className="grid grid-cols-2 gap-2 [&_label]:sr-only">
            <Select label="Birth month" value={birth.month} onChange={(month) => setBirth({ ...birth, month })} options={[['', 'Month'], ...MONTHS]} />
            <Select label="Birth year" value={birth.year} onChange={(year) => setBirth({ ...birth, year })} options={[['', 'Year'], ...Array.from({ length: 90 }, (_, i): [string, string] => [String(thisYear - i), String(thisYear - i)])]} />
          </div>
          <p className="mt-1 text-sm text-muted">Checked once, never saved.</p>
        </fieldset>
        <FormError>{error}</FormError>
        <Button type="submit" tone="primary" busy={busy} disabled={!birth.month || !birth.year} className="w-full">Create account</Button>
      </form>
    </Shell>
  )
}

export function Recover() {
  const [form, setForm] = useState({ username: '', recoveryKey: '', password: '' })
  const [key, setKey] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  if (key) return <Shell title="Here’s your new recovery key" foot={null}><RecoveryKey value={key} onDone={enter} again /></Shell>
  return (
    <Shell title="Reset your password" foot={<><p>Lost your recovery key too? Ask the person who runs this Hallway. They can give you a new one.</p><p><Link href="/login" className={link}>Back to log in</Link></p></>}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), void run(async () => setKey((await api.post<{ recoveryKey: string }>('/recover', form)).recoveryKey)))}>
        <Field label="Username" autoFocus autoComplete="username" autoCapitalize="none" required value={form.username} onChange={set('username')} />
        <Field label="Recovery key" autoComplete="off" spellCheck={false} required value={form.recoveryKey} onChange={set('recoveryKey')} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" hint="You saved this when you signed up." />
        <Field label="New password" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={set('password')} />
        <FormError>{error}</FormError>
        <Button type="submit" tone="primary" busy={busy} className="w-full">Reset password</Button>
      </form>
    </Shell>
  )
}

/** Keeps an invite link while someone who isn't logged in signs up. */
const NEXT = 'hallway.next'
export function rememberDestination(path: string) {
  try {
    if (path.startsWith('/invite/')) sessionStorage.setItem(NEXT, path)
  } catch {
    // Without storage the person can open the link again.
  }
}
/** Where to go after logging in. Forgets it, so it's used once. */
export function takeDestination(): string {
  try {
    const next = sessionStorage.getItem(NEXT)
    sessionStorage.removeItem(NEXT)
    return next ?? '/'
  } catch {
    return '/'
  }
}
