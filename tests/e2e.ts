// Drives real browsers against a real server and database.
// Needs Playwright with Chromium: npm i --no-save playwright && npx playwright install chromium
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { startServer } from './helpers.ts'

const { chromium } = createRequire(import.meta.url)('playwright')
type Page = any

const only = process.argv[2]
const server = await startServer(4110, { NODE_ENV: 'production', RATE_LIMIT_SCALE: '50', RING_SECONDS: '12' })
const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--autoplay-policy=no-user-gesture-required'],
})
mkdirSync('test-results', { recursive: true })

const problems: string[] = []
let n = 0

async function person(name: string, opts: { path?: string; mobile?: boolean; before?: (p: Page) => Promise<void>; expectError?: RegExp } = {}): Promise<Page> {
  const user = `${name.toLowerCase()}${++n}`
  const ctx = await browser.newContext({ viewport: opts.mobile ? { width: 390, height: 780 } : { width: 1280, height: 800 }, hasTouch: !!opts.mobile })
  const page: Page = await ctx.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e: Error) => problems.push(`${user}: ${e.message}`))
  page.on('console', (m: any) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return
    if (/status of 401|ERR_INTERNET_DISCONNECTED/.test(m.text()) || opts.expectError?.test(m.text())) return
    problems.push(`${user}: ${m.text()} ${m.location()?.url ?? ''}`)
  })
  await opts.before?.(page)
  await page.goto(server.url + (opts.path ?? '/signup'))
  if (opts.path) await page.getByRole('link', { name: 'Create an account' }).click()
  await page.getByLabel('Username').fill(user)
  await page.getByLabel('Display name').fill(name)
  await page.getByLabel('Password').fill('purple giraffe lamp')
  await page.getByLabel('Birth month').selectOption('3')
  await page.getByLabel('Birth year').selectOption('2010')
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByText('I saved my key').click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('navigation', { name: 'Spaces' }).waitFor({ state: opts.path ? 'attached' : 'visible' })
  page.user = user
  page.nick = name
  return page
}

const api = (p: Page, method: string, path: string, body?: unknown) =>
  p.evaluate(async ([m, u, b]: any) => {
    const r = await fetch(`/api${u}`, { method: m, headers: b ? { 'Content-Type': 'application/json' } : undefined, body: b ? JSON.stringify(b) : undefined })
    if (!r.ok) throw new Error(`${m} ${u}: ${r.status} ${await r.text()}`)
    return r.json()
  }, [method, path, body])

async function friends(a: Page, b: Page) {
  await api(a, 'POST', '/friends', { username: b.user })
  const { me } = await api(a, 'GET', '/bootstrap')
  await api(b, 'POST', `/friends/${me.id}/accept`)
}
async function openChat(a: Page, b: Page) {
  await a.getByRole('link', { name: /^Friends/ }).click()
  await a.getByRole('tab', { name: 'All' }).click()
  await a.getByRole('button', { name: `Message ${b.nick}` }).click()
  await a.getByRole('textbox', { name: `Message ${b.nick}` }).waitFor()
}
const box = (p: Page) => p.getByRole('textbox', { name: /^Message / })
async function say(p: Page, text: string) {
  await box(p).fill(text)
  await box(p).press('Enter')
}
const log = (p: Page) => p.getByRole('log')
/** Waits until video really moves: the picture has a size and its clock advances. */
const playing = (p: Page, count: number) =>
  p.waitForFunction((want: number) => {
    const w = window as any
    const live = [...document.querySelectorAll('[data-testid="call-stage"] video')].filter((v: any) => v.videoWidth > 0 && v.currentTime > 0.3)
    w.__live = live.length
    return live.length >= want
  }, count, { timeout: 15000 })
const hearing = (p: Page, count: number) => p.waitForFunction((want: number) => [...document.querySelectorAll('audio')].filter((a: any) => a.srcObject && !a.paused && a.currentTime > 0.3).length >= want, count, { timeout: 15000 })
const until = async (what: string, fn: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

const scenarios: Record<string, () => Promise<void>> = {
  async 'friend request to live chat'() {
    const [a, b] = await Promise.all([person('Ada'), person('Bo')])
    await a.getByLabel('Add a friend by username').fill(`@${b.user}`)
    await a.getByRole('button', { name: 'Add', exact: true }).click()
    await a.getByText('Request sent to').waitFor()
    await b.getByRole('tab', { name: /Requests 1/ }).click()
    await b.getByRole('button', { name: 'Accept' }).click()
    await openChat(a, b)
    await say(a, 'first message ever')
    await b.getByRole('link', { name: /Ada.*1$/ }).click() // unread badge, on a conversation B never opened
    await log(b).getByText('first message ever').waitFor()
    await log(a).getByText('Seen').waitFor()

    await box(b).pressSequentially('hmm')
    await a.getByText('Bo is typing…').waitFor()
    await box(b).fill('')
    await say(b, 'reply **bold** and https://example.com/x.')
    assert.equal(await log(a).locator('strong').innerText(), 'bold')
    assert.equal(await log(a).getByRole('link').getAttribute('href'), 'https://example.com/x')

    // React, edit, reply, delete: each one shows up on the other side.
    await log(a).getByText('reply').hover()
    await a.getByRole('button', { name: 'React with 👍' }).click()
    await log(b).getByRole('button', { name: '👍, 1' }).waitFor()
    await box(a).press('ArrowUp')
    await a.getByLabel('Edit message').fill('first message, edited')
    await a.getByLabel('Edit message').press('Enter')
    await log(b).getByText('first message, edited').waitFor()
    await log(b).getByText('(edited)').waitFor()
    await log(a).getByText('reply').hover()
    await a.getByRole('button', { name: 'Reply' }).click()
    await say(a, 'answering that')
    await log(b).getByText('answering that').waitFor()
    await log(a).getByText('answering that').hover()
    await log(a).getByRole('button', { name: 'More' }).last().click()
    await a.getByRole('menuitem', { name: 'Delete' }).click()
    await a.getByRole('button', { name: 'Delete message' }).click()
    await log(b).getByText('answering that').waitFor({ state: 'detached' })

    // Search finds it and jumps to it.
    await b.getByRole('button', { name: 'Search messages' }).click()
    await b.getByLabel('Find a message').fill('EDITED')
    await b.getByRole('complementary', { name: 'Search' }).getByText('first message, edited').click()
    await b.waitForURL(/\?m=\d+/)
  },

  async 'sharing files'() {
    const [a, b] = await Promise.all([person('Cy', { expectError: /status of 400/ }), person('Di')])
    await friends(a, b)
    await openChat(a, b)
    const png = await a.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = 600
      c.height = 300
      const x = c.getContext('2d')!
      x.fillStyle = '#7bb'
      x.fillRect(0, 0, 600, 300)
      return c.toDataURL('image/png').split(',')[1]
    })
    await a.locator('input[type=file]').setInputFiles([
      { name: 'graph.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    ])
    await a.getByRole('button', { name: 'Remove notes.txt' }).waitFor()
    await say(a, 'my notes')
    await openChat(b, a)
    await b.waitForFunction(() => (document.querySelector('[role=log] img[alt="graph.png"]') as HTMLImageElement)?.naturalWidth === 600)
    const wait = b.waitForEvent('download')
    await log(b).getByRole('link', { name: /notes.txt/ }).click()
    assert.equal((await wait).suggestedFilename(), 'notes.txt')
    await a.locator('input[type=file]').setInputFiles([{ name: 'game.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') }])
    await a.getByText('That file type isn’t allowed').waitFor()
  },

  async 'one-to-one video call'() {
    const [a, b] = await Promise.all([person('Eli'), person('Fay')])
    await friends(a, b)
    await openChat(a, b)
    await a.getByRole('button', { name: 'Start a video call' }).click()
    await a.getByText('Calling Fay…').waitFor()
    await b.getByRole('alertdialog', { name: 'Eli is calling' }).waitFor()
    await b.getByRole('button', { name: 'Answer' }).click()
    await Promise.all([playing(a, 2), playing(b, 2), hearing(a, 1), hearing(b, 1)])

    await b.getByTestId('call-stage').getByRole('button', { name: 'Mute' }).click()
    await a.getByTestId('call-stage').getByLabel('Muted').waitFor()
    await b.getByTestId('call-stage').getByRole('button', { name: 'Turn camera off' }).click()
    await until('Fay’s video disappears', async () => (await a.getByTestId('call-stage').locator('video').count()) === 1)
    await b.getByTestId('call-stage').getByRole('button', { name: 'Turn camera on' }).click()
    await playing(a, 2)

    await a.getByRole('button', { name: 'Share your screen' }).click()
    await b.getByTestId('call-stage').getByText('Eli’s screen').waitFor()
    await playing(b, 3)
    await b.screenshot({ path: 'test-results/screen-share.png' })
    await a.getByRole('button', { name: 'Stop sharing your screen' }).click()
    await b.getByTestId('call-stage').getByText('Eli’s screen').waitFor({ state: 'detached' })

    // A hidden tab asks the other side to stop sending video nobody sees.
    const hide = (on: boolean) => b.evaluate((h: boolean) => {
      Object.defineProperty(document, 'hidden', { value: h, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, on)
    const frames = () => b.evaluate(() => document.querySelector<HTMLVideoElement>('video[data-main]')!.getVideoPlaybackQuality().totalVideoFrames)
    await hide(true)
    await b.waitForTimeout(700)
    const paused = await frames()
    await b.waitForTimeout(700)
    assert.ok((await frames()) - paused <= 2, 'video stops while the tab is hidden')
    await hide(false)
    await until('video resumes', async () => (await frames()) > paused + 5)

    // Full screen, and carrying the call while looking elsewhere.
    await a.getByRole('button', { name: 'Full screen' }).click()
    await a.getByRole('button', { name: 'Leave full screen' }).click()
    await a.getByRole('link', { name: /^Friends/ }).click()
    await a.getByTestId('call-dock').getByText('Go back to call').waitFor()
    const before = await a.evaluate(() => document.querySelector('audio')!.currentTime)
    await a.waitForTimeout(500)
    assert.ok((await a.evaluate(() => document.querySelector('audio')!.currentTime)) > before, 'sound continues away from the call')
    await a.getByTestId('call-dock').getByRole('button', { name: 'Leave call' }).click()
    await b.getByTestId('call-stage').waitFor({ state: 'detached' })
    await log(b).getByText('Eli started a call that lasted').waitFor()
  },

  async 'declined and missed calls'() {
    const [a, b] = await Promise.all([person('Gus'), person('Hal')])
    await friends(a, b)
    await openChat(a, b)
    await a.getByRole('button', { name: 'Start a voice call' }).click()
    await b.getByRole('button', { name: 'Decline' }).click()
    await a.getByText('They can’t talk right now.').waitFor()
    await log(a).getByText('Missed call from Gus').waitFor()
    await a.getByRole('button', { name: 'Start a voice call' }).click()
    await b.getByRole('button', { name: 'Decline' }).waitFor()
    await a.getByTestId('call-stage').getByRole('button', { name: 'Leave call' }).click()
    await b.getByRole('button', { name: 'Decline' }).waitFor({ state: 'detached' })
    // In do-not-disturb the call shows as a quiet corner card.
    await b.getByRole('button', { name: 'Your status' }).click()
    await b.getByRole('menuitemradio', { name: 'Do not disturb' }).click()
    await a.getByRole('main').getByText('Do not disturb').waitFor()
  },

  async 'space, voice room with three people, moderation'() {
    const [a, b] = await Promise.all([person('Ivy'), person('Jo')])
    await a.getByRole('button', { name: 'Add a space' }).click()
    await a.getByRole('menuitem', { name: 'Create a space' }).click()
    await a.getByLabel('Name', { exact: true }).fill('Robotics Club')
    await a.getByRole('button', { name: 'Create space' }).click()
    await a.getByRole('button', { name: 'Create invite link' }).click()
    const url: string = await a.getByLabel('Invite link').inputValue()
    await a.keyboard.press('Escape')
    const path = new URL(url).pathname
    await b.goto(url)
    await b.getByRole('button', { name: 'Join space' }).click()
    await b.getByRole('textbox', { name: 'Message #general' }).waitFor()
    // Someone without an account keeps the invite through sign-up.
    const c = await person('Kit', { path })
    await c.getByRole('button', { name: 'Join space' }).click()
    await c.getByRole('textbox', { name: 'Message #general' }).waitFor()

    // A mention reaches someone who is elsewhere. Typing "@jo" offers Jo.
    await b.getByRole('link', { name: /^Home/ }).click()
    await box(a).pressSequentially('hey @jo')
    await a.getByRole('option', { name: /Jo/ }).waitFor()
    await a.keyboard.press('Enter')
    await a.keyboard.press('Enter')
    await b.getByRole('link', { name: 'Robotics Club, something new' }).getByText('1').waitFor()
    await b.getByRole('link', { name: /Robotics Club/ }).click()

    // Contact details in a group get a second look first.
    await say(b, 'text me 555-123-4567')
    await b.getByText('That looks like a phone number').waitFor()
    await b.getByRole('button', { name: 'Edit message' }).click()
    await box(b).fill('')

    for (const p of [a, b, c]) {
      await p.getByRole('link', { name: /Study room/ }).click()
      await p.getByRole('button', { name: 'Join with video' }).click()
      await p.getByTestId('call-stage').waitFor()
    }
    await Promise.all([a, b, c].flatMap((p) => [playing(p, 3), hearing(p, 2)]))
    await a.screenshot({ path: 'test-results/group-call.png' })
    // Mute reaches everyone; the owner can remove someone from the room.
    await c.getByTestId('call-stage').getByRole('button', { name: 'Mute' }).click()
    await a.getByTestId('call-stage').getByLabel('Muted').waitFor()
    await a.getByTestId('call-stage').getByText('Kit', { exact: true }).hover()
    await a.getByRole('button', { name: 'Remove Kit from the room' }).click()
    await c.getByText('You were removed from the call.').waitFor()
    await until('two videos left', async () => (await b.getByTestId('call-stage').locator('video').count()) === 2)

    // Report, then ban through the interface.
    await c.getByRole('link', { name: 'general' }).click()
    await say(c, 'buy cheap stuff')
    await b.getByRole('link', { name: 'general' }).click()
    await log(b).getByText('buy cheap stuff').hover()
    await log(b).getByRole('button', { name: 'More' }).last().click()
    await b.getByRole('menuitem', { name: 'Report' }).click()
    await b.getByLabel('Spam').check()
    await b.getByRole('button', { name: 'Send report' }).click()
    await b.getByText('Thanks for telling us').waitFor()
    await a.getByRole('button', { name: /Robotics Club 1/ }).click()
    await a.getByRole('menuitem', { name: 'Manage space (1 new)' }).click()
    await a.getByText('buy cheap stuff').waitFor()
    await a.getByRole('button', { name: 'View profile' }).click()
    await a.getByRole('button', { name: 'Ban', exact: true }).click()
    await a.getByRole('dialog', { name: 'Ban Kit?' }).getByRole('button', { name: 'Ban' }).click()
    await c.getByText('You were banned from Robotics Club.').waitFor()
    await c.getByText('This conversation isn’t here').waitFor()
  },

  async 'group chat and group call'() {
    const [a, b, c] = await Promise.all([person('Lou'), person('Mo'), person('Ned')])
    await Promise.all([friends(a, b), friends(a, c)])
    await a.getByRole('button', { name: 'New chat' }).click()
    await a.getByRole('dialog').getByText('Mo', { exact: false }).first().click()
    await a.getByRole('dialog').getByText('Ned', { exact: false }).first().click()
    await a.getByLabel('Group name').fill('Lab partners')
    await a.getByRole('button', { name: 'Create group chat' }).click()
    await a.getByRole('textbox', { name: 'Message Lab partners' }).waitFor()
    await say(a, 'welcome')
    await b.getByRole('link', { name: /Lab partners/ }).click()
    await log(b).getByText('welcome').waitFor()
    await a.getByRole('button', { name: 'Start a voice call' }).click()
    await Promise.all([b, c].map((p) => p.getByRole('button', { name: 'Answer' }).click()))
    await Promise.all([a, b, c].map((p) => hearing(p, 2)))
    await b.getByTestId('call-stage').getByRole('button', { name: 'Leave call' }).click()
    await b.getByText('Lou, Ned are in a call').waitFor()
    await hearing(a, 1)
    assert.equal(await a.getByTestId('call-stage').count(), 1, 'group call goes on after one person leaves')
  },

  async 'network trouble'() {
    const [a, b] = await Promise.all([person('Oz', { expectError: /WebSocket|Failed to load|Call setup/ }), person('Pip')])
    await friends(a, b)
    await openChat(a, b)
    await say(a, 'before the drop')
    await openChat(b, a)
    await a.context().setOffline(true)
    await say(a, 'typed while offline')
    await log(a).getByText('Not sent.').waitFor()
    await say(b, 'sent while you were away')
    await a.context().setOffline(false)
    await log(a).getByText('sent while you were away').waitFor({ timeout: 20000 })
    await log(a).getByRole('button', { name: 'Try again' }).click()
    await log(b).getByText('typed while offline').waitFor()
    assert.equal(await log(a).getByText('Not sent.').count(), 0)
  },

  async 'WebSockets blocked: messages still work'() {
    const block = (p: Page) => p.addInitScript(() => {
      ;(window as any).WebSocket = class { constructor() { throw new Error('blocked') } }
    })
    const [a, b] = await Promise.all([person('Quin', { before: block }), person('Rae')])
    await friends(a, b)
    await openChat(a, b)
    await say(a, 'over long polling')
    await openChat(b, a)
    await log(b).getByText('over long polling').waitFor()
    await say(b, 'got it')
    await log(a).getByText('got it').waitFor()
    await a.getByRole('button', { name: 'Settings' }).click()
    await a.getByRole('tab', { name: 'Connection check' }).click()
    await a.getByText('this network blocks WebSockets').waitFor()
  },

  async 'calls blocked: clear explanations'() {
    // The browser finds no network route, as behind a strict school firewall.
    const noRoute = (p: Page) => p.addInitScript(() => {
      const Real = window.RTCPeerConnection
      window.RTCPeerConnection = class extends Real {
        constructor(c?: RTCConfiguration) { super({ ...c, iceServers: [], iceTransportPolicy: 'relay' }) }
      } as any
    })
    const noMedia = (p: Page) => p.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'))
    })
    const [a, b] = await Promise.all([person('Sam', { before: noRoute }), person('Tia', { before: noMedia })])
    await friends(a, b)
    await openChat(a, b)
    await a.getByRole('button', { name: 'Start a video call' }).click()
    await b.getByRole('button', { name: 'Answer' }).click()
    await b.getByText('Hallway isn’t allowed to use your microphone').waitFor()
    await a.getByTestId('call-stage').getByText('Couldn’t connect to Tia').waitFor({ timeout: 32000 })
    await a.screenshot({ path: 'test-results/call-blocked.png' })
    await a.getByRole('button', { name: 'Check connection' }).click()
    await a.getByText('This network seems to block calls').waitFor({ timeout: 12000 })
    await a.keyboard.press('Escape')
    await say(a, 'texting instead')
  },

  async 'phone-size screen'() {
    const [a, b] = await Promise.all([person('Uma', { mobile: true }), person('Vic')])
    await friends(a, b)
    await openChat(a, b)
    await say(a, 'hi from a small screen')
    assert.equal(await a.getByRole('navigation', { name: 'Spaces' }).isVisible(), false)
    await a.screenshot({ path: 'test-results/mobile-chat.png' })
    const wide = await a.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    assert.equal(wide, false, 'no sideways scrolling')
    await a.getByRole('button', { name: 'Back to conversations' }).click()
    await a.getByRole('navigation', { name: 'Spaces' }).waitFor()
    await a.screenshot({ path: 'test-results/mobile-nav.png' })
  },

  async 'settings, theme, log out and recovery'() {
    const a = await person('Wes')
    await a.getByRole('button', { name: 'Settings' }).click()
    await a.getByLabel('Display name').fill('Wesley')
    await a.getByRole('button', { name: 'Save' }).click()
    await a.getByText('Profile saved.').waitFor()
    await a.getByRole('tab', { name: 'Appearance' }).click()
    await a.getByRole('radio', { name: /Whiteboard/ }).click()
    assert.equal(await a.evaluate(() => document.documentElement.dataset.theme), 'light')
    await a.screenshot({ path: 'test-results/light.png' })
    await a.getByRole('tab', { name: 'Account' }).click()
    await a.getByRole('button', { name: 'Make a new key' }).click()
    await a.getByLabel('Your password').fill('purple giraffe lamp')
    await a.getByRole('dialog', { name: 'Make a new recovery key' }).getByRole('button', { name: 'Make a new key' }).click()
    const key = await a.getByTestId('recovery-key').innerText()
    await a.getByText('I saved my key').click()
    await a.getByRole('button', { name: 'Continue' }).click()
    await a.getByRole('button', { name: 'Log out', exact: true }).click()
    await a.getByRole('link', { name: 'Forgot your password?' }).click()
    await a.getByLabel('Username').fill(a.user)
    await a.getByLabel('Recovery key').fill(key)
    await a.getByLabel('New password').fill('seven tall lamps')
    await a.getByRole('button', { name: 'Reset password' }).click()
    await a.getByText('I saved my key').click()
    await a.getByRole('button', { name: 'Continue' }).click()
    await a.getByText('Wesley').first().waitFor()
  },
}

const picked = Object.entries(scenarios).filter(([name]) => !only || name.includes(only))
let failed = 0
// A few at a time: calls encode video, and too many at once would test the computer, not the app.
// The slowest one goes first, so it doesn't hold up the end.
const total = picked.length
const queue = picked.sort(([a], [b]) => Number(b.startsWith('calls blocked')) - Number(a.startsWith('calls blocked')))
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [name, fn] = job
      const start = Date.now()
      try {
        await fn()
        console.log(`✓ ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`)
      } catch (e) {
        failed++
        console.log(`✗ ${name}\n  ${(e as Error).message.split('\n').slice(0, 5).join('\n  ')}\n  ${(e as Error).stack?.match(/e2e\.ts:\d+/g)?.join(' < ')}`)
      }
    }
  }),
)
for (const p of [...new Set(problems)]) console.log(`! browser error: ${p}`)
await browser.close()
await server.stop()
console.log(failed || problems.length ? `${failed} failed, ${problems.length} browser errors` : `All ${total} scenarios passed`)
process.exit(failed || problems.length ? 1 : 0)
