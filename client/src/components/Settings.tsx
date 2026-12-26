import { CheckCircle2, CircleAlert, CircleX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Me, UserSettings } from '../../../shared/types'
import { api, errorText } from '../lib/api'
import { levelOf } from '../lib/call'
import { useDevices } from '../lib/devices'
import { formatWhen } from '../lib/format'
import { runChecks, type Check } from '../lib/netcheck'
import { canNotify } from '../lib/notify'
import { setPrefs, usePrefs } from '../lib/prefs'
import { logOut } from '../lib/socket'
import { playMessage } from '../lib/sound'
import { attempt, toast, useStore } from '../lib/store'
import { squarePicture } from '../lib/upload'
import { DeviceSettings } from './Call'
import { RecoveryKey } from './RecoveryKey'
import { TabbedDialog } from './TabbedDialog'
import { Avatar, Button, Dialog, Field, FormError, hueColor, Select, Spinner, Toggle, useAction, useLoad, UserAvatar } from './ui'

export default function Settings({ tab }: { tab?: string }) {
  return (
    <TabbedDialog
      title="Settings"
      start={tab}
      tabs={[
        ['profile', 'Profile', () => <ProfileTab />],
        ['privacy', 'Privacy & safety', () => <PrivacyTab />],
        ['notifications', 'Notifications', () => <NotificationsTab />],
        ['devices', 'Voice & video', () => <DevicesTab />],
        ['connection', 'Connection check', () => <ConnectionTab />],
        ['look', 'Appearance', () => <LookTab />],
        ['account', 'Account', () => <AccountTab />],
      ]}
    />
  )
}

export function PicturePicker({ onPick, onRemove, children }: { onPick: (b: Blob) => Promise<unknown>; onRemove?: () => void; children: React.ReactNode }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const choose = async (f: File | undefined) => {
    if (!f) return
    setBusy(true)
    try {
      await onPick(new Blob([await squarePicture(f)], { type: 'application/octet-stream' }))
    } catch (e) {
      toast(errorText(e), 'error')
    }
    setBusy(false)
  }
  return (
    <div className="flex items-center gap-4">
      {children}
      <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ''))} />
        <Button small busy={busy} onClick={() => input.current?.click()}>Change picture</Button>
        {onRemove && <Button small tone="ghost" onClick={onRemove}>Remove</Button>}
      </div>
    </div>
  )
}

export function HuePicker({ value, onChange }: { value: number; onChange: (h: number) => void }) {
  return (
    <div role="radiogroup" aria-label="Color" className="flex flex-wrap gap-2">
      {[8, 28, 45, 90, 150, 180, 205, 235, 275, 325].map((h) => (
        <button key={h} type="button" role="radio" aria-checked={value === h} aria-label={`Color ${h}`} onClick={() => onChange(h)} className={`h-8 w-8 rounded-[34%] ${value === h ? 'ring-2 ring-chalk ring-offset-2 ring-offset-board' : ''}`} style={{ background: hueColor(h) }} />
      ))}
    </div>
  )
}

function ProfileTab() {
  const me = useStore((s) => s.me)
  const [form, setForm] = useState({ displayName: me.displayName, bio: me.bio, hue: me.hue })
  const { busy, error, run } = useAction()
  const changed = form.displayName !== me.displayName || form.bio !== me.bio || form.hue !== me.hue
  return (
    <div className="space-y-5">
      <PicturePicker onPick={(b) => api.post('/me/avatar', b)} onRemove={me.avatar ? () => void attempt(() => api.del('/me/avatar')) : undefined}>
        <Avatar user={{ ...me, ...form }} size={76} />
      </PicturePicker>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), void run(async () => { await api.patch('/me', form); toast('Profile saved.', 'success') }))}>
        <Field label="Display name" required maxLength={32} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} hint={`Your username is @${me.username}. Friends use it to add you.`} />
        <div>
          <label htmlFor="bio" className="mb-1 block text-sm font-medium">About me</label>
          <textarea id="bio" rows={3} maxLength={190} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} className="field resize-none" />
          <p className="mt-1 text-sm text-muted">Leave out your full name, school, address and phone number.</p>
        </div>
        {!me.avatar && <div><p className="mb-2 text-sm font-medium">Color</p><HuePicker value={form.hue} onChange={(hue) => setForm({ ...form, hue })} /></div>}
        <FormError>{error}</FormError>
        <Button type="submit" tone="primary" busy={busy} disabled={!changed}>Save</Button>
      </form>
    </div>
  )
}

function PrivacyTab() {
  const s = useStore((x) => x.me.settings)
  const blocked = useStore((x) => x.friends.blocked)
  const users = useStore((x) => x.users)
  const save = (settings: Partial<UserSettings>) => void attempt(async () => useStore.setState({ me: await api.patch<Me>('/me', { settings }) }))
  return (
    <div className="space-y-5">
      <Select label="Who can send you messages" value={s.dmFrom} onChange={(v) => save({ dmFrom: v as UserSettings['dmFrom'] })} options={[['friends', 'Only friends'], ['spaces', 'Friends and people in my spaces']]} />
      <Select label="Who can send you friend requests" value={s.requestsFrom} onChange={(v) => save({ requestsFrom: v as UserSettings['requestsFrom'] })} options={[['everyone', 'Anyone who knows my username'], ['spaces', 'People in my spaces'], ['nobody', 'Nobody']]} />
      <div className="divide-y divide-line/60">
        <Toggle label="Cover strong language" hint="Replaces swear words from other people with ***." checked={s.filterLanguage} onChange={(filterLanguage) => save({ filterLanguage })} />
        <Toggle label="Read receipts" hint="Shows friends when you’ve seen their messages. If it’s off, you don’t see theirs either." checked={s.readReceipts} onChange={(readReceipts) => save({ readReceipts })} />
        <Toggle label="Show when I’m typing" checked={s.showTyping} onChange={(showTyping) => save({ showTyping })} />
        <Toggle label="Show when I was last active" checked={s.showLastActive} onChange={(showLastActive) => save({ showLastActive })} />
        <Toggle label="Always hide my IP address in calls" hint="Calls with friends normally connect directly, so your IP address, which can hint at your area, is visible to them. This sends every call through the relay server instead, if this Hallway has one." checked={s.hideIp} onChange={(hideIp) => save({ hideIp })} />
      </div>
      <section>
        <h3 className="mb-1">Blocked people</h3>
        {blocked.length ? blocked.map((id) => (
          <div key={id} className="flex items-center gap-3 py-1.5">
            <UserAvatar id={id} size={32} />
            <span className="flex-1 truncate">{users[id]?.displayName} <span className="text-muted">@{users[id]?.username}</span></span>
            <Button small onClick={() => attempt(() => api.del(`/blocks/${id}`))}>Unblock</Button>
          </div>
        )) : <p className="text-sm text-muted">You haven’t blocked anyone.</p>}
      </section>
    </div>
  )
}

function NotificationsTab() {
  const p = usePrefs()
  const [permission, setPermission] = useState(canNotify() ? Notification.permission : 'denied')
  const enable = async (on: boolean) => {
    if (!on) return setPrefs({ desktop: false })
    const answer = await Notification.requestPermission()
    setPermission(answer)
    setPrefs({ desktop: answer === 'granted' })
  }
  return (
    <div className="divide-y divide-line/60">
      <Toggle label="Desktop notifications" disabled={!canNotify() || permission === 'denied'} checked={p.desktop && permission === 'granted'} onChange={enable}
        hint={!canNotify() ? 'This browser doesn’t support notifications.' : permission === 'denied' ? 'Notifications are blocked for this site. Change that in your browser’s website settings, if your school allows it.' : 'Shows new messages and calls while Hallway is open in another tab or behind other windows.'} />
      <Toggle label="Sounds" hint="For messages, calls and people joining." checked={p.sounds} onChange={(sounds) => (setPrefs({ sounds }), sounds && playMessage())} />
      <p className="pt-3 text-sm text-muted">In spaces you’re only notified when someone mentions you with @. Set your status to Do not disturb to silence everything.</p>
    </div>
  )
}

function DevicesTab() {
  const p = usePrefs()
  const { reload } = useDevices()
  return (
    <div className="space-y-5">
      <DeviceTest onNames={reload} />
      <DeviceSettings />
      <div>
        <label htmlFor="volume" className="mb-1 block text-sm font-medium">Call volume</label>
        <input id="volume" type="range" min={0} max={1} step={0.05} value={p.volume} onChange={(e) => setPrefs({ volume: Number(e.target.value) })} className="w-full accent-[rgb(var(--pencil))]" />
      </div>
      <Toggle label="Mirror my own video" hint="Only you see it mirrored." checked={p.mirror} onChange={(mirror) => setPrefs({ mirror })} />
    </div>
  )
}

function DeviceTest({ onNames }: { onNames: () => void }) {
  const { micId, cameraId, mirror } = usePrefs()
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [on, setOn] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    let mine: MediaStream | undefined
    const id = (x: string) => (x ? { deviceId: { ideal: x } } : true)
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser or page can’t use the camera or microphone.')
      return
    }
    navigator.mediaDevices
      .getUserMedia({ audio: id(micId), video: id(cameraId) })
      .catch(() => navigator.mediaDevices.getUserMedia({ audio: id(micId) }))
      .then(
        (s) => {
          mine = s
          if (!live) return s.getTracks().forEach((t) => t.stop())
          setError(null)
          setStream(s)
          onNames()
        },
        () => live && setError('Hallway can’t use your microphone or camera. Allow them next to the web address, or ask whether your school has turned them off.'),
      )
    return () => {
      live = false
      mine?.getTracks().forEach((t) => t.stop())
      setStream(null)
    }
  }, [on, micId, cameraId])
  useEffect(() => {
    if (!stream) return
    if (video.current) video.current.srcObject = stream
    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    ctx.createMediaStreamSource(stream).connect(analyser)
    const data = new Uint8Array(analyser.fftSize)
    const t = setInterval(() => bar.current && (bar.current.style.transform = `scaleX(${Math.min(1, levelOf({ analyser, data }) * 6)})`), 80)
    return () => {
      clearInterval(t)
      void ctx.close()
    }
  }, [stream])
  const hasVideo = !!stream?.getVideoTracks().length
  return (
    <div className="space-y-3">
      {on && (
        <div className="relative grid aspect-video max-w-sm place-items-center overflow-hidden rounded-2xl bg-wall text-sm text-muted">
          {error ? <p className="p-5 text-center">{error}</p> : !stream ? <Spinner /> : hasVideo ? <video ref={video} autoPlay muted playsInline className={`h-full w-full object-cover ${mirror ? '-scale-x-100' : ''}`} /> : 'No camera found'}
          {stream && <div className="absolute inset-x-3 bottom-3 h-2 overflow-hidden rounded-full bg-black/50"><div ref={bar} className="h-full origin-left rounded-full bg-go" style={{ transform: 'scaleX(0)' }} /></div>}
        </div>
      )}
      {stream && <p className="text-sm text-muted">Say something. The green bar should move.</p>}
      <Button small onClick={() => (setOn(!on), setError(null))}>{on ? 'Stop test' : 'Test camera and microphone'}</Button>
    </div>
  )
}

const ICON = { good: <CheckCircle2 size={20} className="text-go" />, warn: <CircleAlert size={20} className="text-pencil-ink" />, bad: <CircleX size={20} className="text-eraser" />, running: <Spinner size={18} /> }

function ConnectionTab() {
  const [checks, setChecks] = useState<Check[]>([])
  const [busy, setBusy] = useState(false)
  const start = async () => {
    setBusy(true)
    setChecks([])
    await runChecks((c) => setChecks((old) => (old.some((x) => x.id === c.id) ? old.map((x) => (x.id === c.id ? c : x)) : [...old, c])))
    setBusy(false)
  }
  useEffect(() => void start(), [])
  const by = Object.fromEntries(checks.map((c) => [c.id, c.state]))
  const blocked = !busy && by.browser === 'good' && by.direct === 'bad' && by.relay !== 'good'
  return (
    <div className="space-y-4">
      <p className="text-muted">Tests which parts of Hallway your current network allows.</p>
      <ul className="space-y-3">
        {checks.map((c) => (
          <li key={c.id} className="flex gap-3">
            <span className="grid w-6 shrink-0 place-items-center self-start pt-0.5">{ICON[c.state]}</span>
            <span><span className="block font-medium">{c.label}</span><span className="text-sm text-muted">{c.detail}</span></span>
          </li>
        ))}
      </ul>
      {blocked && (
        <div className="rounded-2xl bg-pencil/15 p-4 text-sm">
          <p className="font-semibold">This network seems to block calls</p>
          <p className="mt-1">Many schools do this on purpose, and Hallway doesn’t try to get around it. You can keep messaging here and call from home, or ask your school’s IT team whether they allow WebRTC calls.</p>
        </div>
      )}
      <Button small busy={busy} onClick={start}>Test again</Button>
    </div>
  )
}

function LookTab() {
  const { theme } = usePrefs()
  return (
    <div role="radiogroup" aria-label="Theme" className="grid max-w-sm grid-cols-2 gap-3">
      {([['dark', 'Chalkboard', '#1c2522', '#e9efeb'], ['light', 'Whiteboard', '#f9fbfa', '#1b2621']] as const).map(([id, name, bg, fg]) => (
        <button key={id} role="radio" aria-checked={theme === id} onClick={() => setPrefs({ theme: id })} className={`rounded-2xl p-1.5 text-left ${theme === id ? 'ring-2 ring-pencil' : 'ring-1 ring-line'}`}>
          <span className="flex h-20 flex-col justify-end gap-1.5 rounded-xl p-3" style={{ background: bg }}>
            <span className="h-2 w-3/4 rounded" style={{ background: fg, opacity: 0.8 }} />
            <span className="h-2 w-1/2 rounded bg-pencil" />
          </span>
          <span className="block px-2 py-1.5 font-medium">{name}</span>
        </button>
      ))}
    </div>
  )
}

interface SessionRow { label: string; lastUsedAt: string; createdAt: string; current: boolean }

function AccountTab() {
  const me = useStore((s) => s.me)
  const [pw, setPw] = useState({ current: '', next: '' })
  const [ask, setAsk] = useState<'key' | 'delete' | null>(null)
  const { busy, error, run } = useAction()
  const sessions = useLoad(() => api.get<SessionRow[]>('/me/sessions'), [])
  return (
    <div className="space-y-7">
      <section className="flex items-center justify-between gap-3">
        <p>Logged in as <b>@{me.username}</b></p>
        <Button small onClick={logOut}>Log out</Button>
      </section>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), void run(async () => { await api.post('/me/password', pw); setPw({ current: '', next: '' }); sessions.reload(); toast('Password changed. Other devices were logged out.', 'success') }))}>
        <h3>Change password</h3>
        <input type="text" name="username" autoComplete="username" value={me.username} readOnly hidden />
        <Field label="Current password" type="password" autoComplete="current-password" required value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
        <Field label="New password" type="password" autoComplete="new-password" required minLength={8} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
        <FormError>{error}</FormError>
        <Button small type="submit" tone="primary" busy={busy}>Change password</Button>
      </form>
      <section>
        <h3>Recovery key</h3>
        <p className="mb-2 text-sm text-muted">Lost it, or think someone saw it? Make a new one. The old key stops working.</p>
        <Button small onClick={() => setAsk('key')}>Make a new key</Button>
      </section>
      <section>
        <h3>Where you’re logged in</h3>
        <ul className="my-2 space-y-1 text-sm">
          {sessions.data?.map((s, i) => <li key={i} className="flex justify-between gap-3"><span>{s.label}{s.current && <span className="text-go"> (this one)</span>}</span><span className="text-muted">{formatWhen(s.lastUsedAt)}</span></li>)}
        </ul>
        {(sessions.data?.length ?? 0) > 1 && <Button small onClick={() => attempt(() => api.post('/me/sessions/end-others'), 'Logged out everywhere else.').then(sessions.reload)}>Log out everywhere else</Button>}
      </section>
      <section>
        <h3>Delete account</h3>
        <p className="mb-2 text-sm text-muted">Removes your profile, messages and files for good. Spaces you own pass to another member.</p>
        <Button small tone="danger" onClick={() => setAsk('delete')}>Delete my account</Button>
      </section>
      {ask && <PasswordPrompt kind={ask} onClose={() => setAsk(null)} />}
    </div>
  )
}

function PasswordPrompt({ kind, onClose }: { kind: 'key' | 'delete'; onClose: () => void }) {
  const [current, setCurrent] = useState('')
  const [key, setKey] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const go = () => run(async () => {
    if (kind === 'key') setKey((await api.post<{ recoveryKey: string }>('/me/recovery-key', { current })).recoveryKey)
    else await api.post('/me/delete', { current })
  })
  return (
    <Dialog title={key ? 'Your new recovery key' : kind === 'key' ? 'Make a new recovery key' : 'Delete your account?'} onClose={onClose}>
      {key ? <RecoveryKey value={key} again onDone={onClose} /> : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), void go())}>
          {kind === 'delete' && <p className="text-muted">This can’t be undone. Everything you wrote disappears for everyone.</p>}
          <Field label="Your password" type="password" autoFocus autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          <FormError>{error}</FormError>
          <Button type="submit" tone={kind === 'key' ? 'primary' : 'danger'} busy={busy} className="w-full">{kind === 'key' ? 'Make a new key' : 'Delete my account'}</Button>
        </form>
      )}
    </Dialog>
  )
}

