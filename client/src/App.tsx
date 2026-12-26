import { CheckCircle2, CircleAlert, Info, WifiOff, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useLocation, useSearch } from 'wouter'
import { IncomingCall, RemoteAudio } from './components/Call'
import { ChatView } from './components/ChatView'
import { Modals } from './components/Dialogs'
import { HomeSidebar, MePanel, Rail, SpaceSidebar } from './components/Nav'
import { Button, Empty, Spinner } from './components/ui'
import { api, ApiError } from './lib/api'
import { nav } from './lib/notify'
import { dismissToast, loadConfig, openModal, useStore } from './lib/store'
import { enter, Login, Recover, rememberDestination, SignUp, takeDestination } from './pages/Auth'
import { Friends } from './pages/Friends'

const Discover = lazy(() => import('./pages/Discover').then((m) => ({ default: m.Discover })))
const InvitePage = lazy(() => import('./pages/Discover').then((m) => ({ default: m.InvitePage })))
const Admin = lazy(() => import('./pages/Admin').then((m) => ({ default: m.Admin })))

async function start() {
  useStore.setState({ phase: 'loading' })
  if (!(await loadConfig())) return
  try {
    await api.get('/me/sessions')
    enter()
  } catch (e) {
    useStore.setState({ phase: e instanceof ApiError && e.status === 401 ? 'signed-out' : 'unreachable' })
  }
}

export function App() {
  const phase = useStore((s) => s.phase)
  const [path, go] = useLocation()
  useEffect(() => void start(), [])
  nav.go = go

  let page: React.ReactNode
  if (phase === 'unreachable') page = <Unreachable />
  else if (phase === 'loading') page = <Loading />
  else if (phase === 'signed-out') {
    rememberDestination(path)
    page = path === '/signup' ? <SignUp /> : path === '/recover' ? <Recover /> : <Login />
  } else page = <Main />
  return (
    <>
      {page}
      <Toasts />
    </>
  )
}

function Loading() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 9000)
    return () => clearTimeout(t)
  }, [])
  return (
    <div className="screen grid place-items-center bg-board">
      <div className="flex flex-col items-center gap-4 px-6 text-center">
        <Spinner size={30} />
        {slow && (
          <>
            <p className="max-w-sm text-muted">This is taking a while. Your network may be slow, or it may block the live connection Hallway needs.</p>
            <Button onClick={() => location.reload()}>Reload</Button>
          </>
        )}
      </div>
    </div>
  )
}

function Unreachable() {
  return (
    <div className="screen grid place-items-center bg-board">
      <Empty title="Can’t reach Hallway" action={<Button tone="primary" onClick={() => start()}>Try again</Button>}>
        Check your Wi-Fi. If other websites work, your school’s network may be blocking this one. That’s up to your school’s IT team.
      </Empty>
    </div>
  )
}

function Main() {
  const [path, go] = useLocation()
  const search = useSearch()
  const navOpen = useStore((s) => s.navOpen)
  const spaces = useStore((s) => s.spaces)
  const dms = useStore((s) => s.dms)

  const [, section, a, b] = path.split('/')
  const space = section === 's' ? spaces.find((s) => s.id === Number(a)) : undefined
  const channel = section === 's' ? space?.channels.find((c) => c.id === Number(b)) : section === 'c' ? dms.find((c) => c.id === Number(a)) : undefined
  const wanted = new URLSearchParams(search).get('m')
  const jumpTo = useMemo(() => (wanted ? { id: Number(wanted), key: Date.now() } : null), [wanted, path])

  useEffect(() => {
    if (['login', 'signup', 'recover'].includes(section)) go(takeDestination(), { replace: true })
    if (section === 's' && space && !channel) {
      const first = space.channels.find((c) => c.kind === 'text' && !c.readOnly) ?? space.channels.find((c) => c.kind === 'text')
      if (first) go(`/s/${space.id}/${first.id}`, { replace: true })
    }
  }, [path, space, channel])
  useEffect(() => {
    if (section === 'invite' || section === 'discover' || section === 'admin' || (section === 'c' && a)) useStore.setState({ navOpen: false })
  }, [path])

  let main: React.ReactNode
  if (channel) main = <ChatView channel={channel} space={space} jumpTo={jumpTo} />
  else if (section === 's' && space) main = null
  else if (section === 's' || section === 'c') main = <Empty title="This conversation isn’t here" action={<Button onClick={() => (go('/'), useStore.setState({ navOpen: true }))}>Go home</Button>}>It may have been deleted, or you’re no longer part of it.</Empty>
  else if (section === 'discover') main = <Discover />
  else if (section === 'invite') main = <InvitePage code={a ?? ''} />
  else if (section === 'admin') main = <Admin />
  else main = <Friends />

  return (
    <div className="screen flex flex-col">
      <LiveBanner />
      <div className="flex min-h-0 flex-1">
        <div className={`${navOpen ? 'flex' : 'hidden'} w-full shrink-0 md:flex md:w-auto`}>
          <Rail />
          <div className="flex min-w-0 flex-1 flex-col bg-side md:w-[232px] md:flex-none lg:w-[256px]">
            {space ? <SpaceSidebar space={space} /> : <HomeSidebar />}
            <MePanel />
          </div>
        </div>
        <main className={`${navOpen ? 'hidden' : 'block'} min-w-0 flex-1 bg-board md:block`}>
          <Suspense fallback={<div className="grid h-full place-items-center"><Spinner size={26} /></div>}>{main}</Suspense>
        </main>
      </div>
      <Modals />
      <IncomingCall />
      <RemoteAudio />
    </div>
  )
}

/** Appears only when the connection has been gone long enough to matter. */
function LiveBanner() {
  const live = useStore((s) => s.live)
  const since = useStore((s) => s.liveSince)
  const [show, setShow] = useState(false)
  useEffect(() => {
    if (live === 'online') return setShow(false)
    const t = setTimeout(() => setShow(true), 2500)
    return () => clearTimeout(t)
  }, [live, since === 0])
  if (!show) return null
  return (
    <div role="status" className="flex shrink-0 items-center justify-center gap-2 bg-pencil px-4 py-1.5 text-center text-sm font-medium text-on-pencil">
      <WifiOff size={15} className="shrink-0" />
      {navigator.onLine ? 'Reconnecting to Hallway. New messages will show up when you’re back.' : 'You’re offline. Check your Wi-Fi.'}
      {navigator.onLine && <button className="underline" onClick={() => openModal({ type: 'settings', tab: 'connection' })}>Check connection</button>}
    </div>
  )
}

const TOAST_ICON = { info: <Info size={18} className="text-muted" />, error: <CircleAlert size={18} className="text-eraser" />, success: <CheckCircle2 size={18} className="text-go" /> }

function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-3 top-16 z-[70] flex flex-col items-center gap-2">
      {toasts.map((t) => (
        <div key={t.id} role={t.tone === 'error' ? 'alert' : 'status'} className="pointer-events-auto flex max-w-md animate-rise items-start gap-2.5 rounded-2xl border border-line bg-side py-2.5 pl-4 pr-2 text-sm shadow-2xl">
          <span className="mt-px shrink-0">{TOAST_ICON[t.tone]}</span>
          <span className="flex-1">{t.text}</span>
          <button aria-label="Dismiss" onClick={() => dismissToast(t.id)} className="rounded-lg p-0.5 text-muted hover:text-chalk"><X size={16} /></button>
        </div>
      ))}
    </div>
  )
}
