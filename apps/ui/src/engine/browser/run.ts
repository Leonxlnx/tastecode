/**
 * Runs one of the server's agent browser commands on a chat's Browser pane, in the page: the
 * pane is the designer's (apps/ui/src/panel/Browser.tsx, reached through browse.ts's drivers),
 * the rules are the classic client's (its agent-browser-executor). Every refusal is an
 * `ok: false` answer with a reason the agent reads; nothing here trusts the server's checks
 * alone.
 *
 * Clicks and typing run in a JavaScript world of TasteCode's own on the page (the desktop
 * shell's `agentBrowserIsolated`), where the page can't replace `querySelector`, property
 * descriptors or labels, so the password and payment field check can't be talked round. While
 * the agent uses a page, the shell drops the downloads it starts (`setAgentBrowserGuest`).
 */
import type { AgentBrowserAnswer, AgentBrowserCommand } from '@yolren/contracts'

type Picture = { isEmpty(): boolean; toDataURL(): string }

/** The part of the Browser pane's `<webview>` a command uses. */
export type AgentView = {
  getURL(): string
  getTitle(): string
  isLoading(): boolean
  getWebContentsId(): number
  executeJavaScript(code: string): Promise<unknown>
  capturePage(): Promise<Picture>
}

/** The Browser pane as browse.ts's driver gives it. */
export type AgentPage = {
  go(url: string): Promise<{ url: string; title: string; error?: string }>
  settle(): Promise<unknown>
  /** The page's view once something is loaded in it, else null. */
  view(): AgentView | null
  /** The page's console, newest last, with when each line came (ms since the epoch). */
  lines(): readonly { level: 'error' | 'warning' | 'info' | 'debug'; text: string; time: number }[]
}

/** The desktop shell's calls for the agent's page (`window.harness`, apps/desktop preload). */
type AgentBridge = {
  setAgentBrowserGuest?: (webContentsId: number, driven: boolean) => Promise<void>
  agentBrowserIsolated?: (webContentsId: number, code: string) => Promise<unknown>
}

const bridge = (): AgentBridge | undefined =>
  typeof window === 'undefined' ? undefined : (window as { harness?: AgentBridge }).harness

/** A load the server gives 30 s: the answer has to be back before that. */
const LOAD_MS = 25_000
const SHOT_MS = 6_000
/** A screenshot is drawn at the page's width in CSS pixels, never wider than this. */
export const SHOT_WIDTH = 1600
/** How long a page stays the agent's (its downloads dropped) after its last command. */
const DRIVEN_MS = 4_000

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const within = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([promise, pause(ms).then(() => null)])

/**
 * A field an agent never types into: passwords and payment details. Checked in the page itself,
 * on the element the selector names, by type, autocomplete hint and the words that label it.
 * "card" counts as a word of its own (card_number, paymentCardNumber, Card holder), not as part
 * of another word such as "postcards" or "scorecard"; camelCase is split into words first.
 */
const SENSITIVE_FIELD_CHECK = `(element) => {
  if (!element) return 'missing'
  const raw = [element.type, element.name, element.id, element.placeholder,
    element.getAttribute('autocomplete'), element.getAttribute('aria-label'),
    element.labels ? [...element.labels].map((label) => label.textContent).join(' ') : '']
    .filter(Boolean).join(' ')
  const words = raw.toLowerCase()
  const cardWords = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
  if (element.type === 'password') return 'password'
  if (/(^|[^a-z])(payment|billing|credit|debit|gift)?card(holder(name)?|number|num|no|name|code|s)?(input)?([^a-z]|$)|kartennummer/.test(cardWords)) return 'payment'
  if (/\\bcc-|cvc|cvv|csc|security code|expir|iban|routing number|account number/.test(words)) return 'payment'
  if (/password|passcode|passwort|\\bpin\\b|one-time-code/.test(words)) return 'password'
  return 'ok'
}`

export const REFUSED = {
  password: 'TasteCode does not let an agent type into password or sign-in code fields.',
  payment: 'TasteCode does not let an agent type into payment fields.',
  missing: 'No element matches that selector.',
  noPage: 'No page is open in the browser. Open one first.',
  noIsolated: 'This TasteCode app cannot click or type in its browser. Update it, then try again.',
  hidden:
    "The browser isn't on screen right now (another tab is up, or the window is hidden), so there's nothing to capture.",
} as const

const LEVELS = { error: 'error', warning: 'warn', info: 'info', debug: 'debug' } as const

/** Pages the agent uses now, by their webContents id, with when they stop being its. */
const driven = new Map<number, ReturnType<typeof setTimeout>>()

/** The page is the agent's until a moment after its last command: the shell drops its downloads. */
async function drive(view: AgentView) {
  const set = bridge()?.setAgentBrowserGuest
  if (!set) return
  const id = view.getWebContentsId()
  const was = driven.get(id)
  if (was) clearTimeout(was)
  else await set(id, true).catch(() => undefined)
  driven.set(
    id,
    setTimeout(() => {
      driven.delete(id)
      void set(id, false).catch(() => undefined)
    }, DRIVEN_MS),
  )
}

function isolated(view: AgentView, code: string): Promise<unknown> {
  const run = bridge()?.agentBrowserIsolated
  if (!run) return Promise.reject(new Error(REFUSED.noIsolated))
  return run(view.getWebContentsId(), code)
}

/** The capture as a PNG at a width (the page's in CSS pixels), on white, as base64. */
async function pngOf(picture: Picture, cssWidth: number | undefined): Promise<string | null> {
  const image = new Image()
  image.src = picture.toDataURL()
  try {
    await image.decode()
  } catch {
    return null
  }
  if (!image.naturalWidth || !image.naturalHeight) return null
  const width = Math.min(SHOT_WIDTH, Math.round(cssWidth ?? image.naturalWidth))
  const height = Math.max(1, Math.round((image.naturalHeight * width) / image.naturalWidth))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const pen = canvas.getContext('2d')
  if (!pen) return null
  pen.fillStyle = '#fff'
  pen.fillRect(0, 0, width, height)
  pen.drawImage(image, 0, 0, width, height)
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '')
}

/** After a click: a moment for what it started, and the load if it started one. */
async function settled(page: AgentPage, view: AgentView) {
  await pause(350)
  if (view.isLoading()) await within(page.settle(), 10_000)
}

export async function runAgentCommand(
  command: AgentBrowserCommand,
  page: AgentPage,
): Promise<AgentBrowserAnswer> {
  const id = command.id
  const refuse = (error: string): AgentBrowserAnswer => ({ id, ok: false, error })
  const at = (view: AgentView) => ({
    id,
    ok: true as const,
    url: view.getURL().slice(0, 2_048),
    title: view.getTitle().slice(0, 512),
  })
  try {
    if (command.action === 'open' || command.action === 'navigate') {
      const before = page.view()
      if (before) await drive(before)
      const loaded = await within(page.go(command.url), LOAD_MS)
      if (!loaded) return refuse(`${command.url} is still loading after ${LOAD_MS / 1000} s.`)
      if (loaded.error) return refuse(`Couldn't load ${command.url}: ${loaded.error}`)
      const view = page.view()
      if (view) await drive(view)
      return { id, ok: true, url: loaded.url.slice(0, 2_048), title: loaded.title.slice(0, 512) }
    }
    const view = page.view()
    if (!view) return refuse(REFUSED.noPage)
    await drive(view)
    switch (command.action) {
      case 'screenshot': {
        // A capture is in device pixels, twice the page's CSS pixels on a Retina screen, and a
        // click takes CSS pixels: drawn at the page's CSS width, a point read off the picture is
        // the point to click.
        const width = await (
          bridge()?.agentBrowserIsolated
            ? isolated(view, 'window.innerWidth')
            : view.executeJavaScript('window.innerWidth')
        ).catch(() => undefined)
        const picture = await within(view.capturePage(), SHOT_MS)
        if (!picture || picture.isEmpty()) return refuse(REFUSED.hidden)
        const png = await pngOf(
          picture,
          typeof width === 'number' && width >= 1 ? width : undefined,
        )
        if (!png) return refuse("The screenshot couldn't be read.")
        return { ...at(view), png }
      }
      case 'click': {
        // A DOM click from TasteCode's own world: native input events don't reach a page whose
        // window is in the background, which is where an agent often works.
        const target =
          command.selector === undefined
            ? `document.elementFromPoint(${command.x ?? 0}, ${command.y ?? 0})`
            : `document.querySelector(${JSON.stringify(command.selector)})`
        const outcome = await isolated(
          view,
          `(() => {
            const element = ${target}
            if (!element) return 'missing'
            if (${command.selector !== undefined}) element.scrollIntoView({ block: 'center', inline: 'center' })
            if (typeof element.click === 'function') element.click()
            else element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window,
              clientX: ${command.x ?? 0}, clientY: ${command.y ?? 0} }))
            return 'ok'
          })()`,
        )
        if (outcome !== 'ok') return refuse(REFUSED.missing)
        await settled(page, view)
        return at(view)
      }
      case 'type': {
        const outcome = await isolated(
          view,
          `(() => {
            const element = document.querySelector(${JSON.stringify(command.selector)})
            const verdict = (${SENSITIVE_FIELD_CHECK})(element)
            if (verdict !== 'ok') return verdict
            element.focus()
            const prototype = element instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
            const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
            if (element.isContentEditable) element.textContent = ${JSON.stringify(command.text)}
            else if (setter) setter.call(element, ${JSON.stringify(command.text)})
            else return 'missing'
            element.dispatchEvent(new Event('input', { bubbles: true }))
            element.dispatchEvent(new Event('change', { bubbles: true }))
            return 'ok'
          })()`,
        )
        if (outcome !== 'ok')
          return refuse(
            outcome === 'password' || outcome === 'payment' ? REFUSED[outcome] : REFUSED.missing,
          )
        return at(view)
      }
      case 'scroll':
        await view.executeJavaScript(`window.scrollBy(${command.dx}, ${command.dy})`)
        return at(view)
      case 'read_text': {
        const text = await view.executeJavaScript(
          command.selector === undefined
            ? `document.body ? document.body.innerText : ''`
            : `(document.querySelector(${JSON.stringify(command.selector)}) || {}).innerText ?? null`,
        )
        if (typeof text !== 'string') return refuse(REFUSED.missing)
        return { ...at(view), text }
      }
      case 'console': {
        const since = command.since ?? 0
        const lines = page
          .lines()
          .filter((line) => line.time >= since)
          .map((line) => ({ level: LEVELS[line.level], text: line.text, at: line.time }))
        return { ...at(view), console: lines }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return refuse(message || 'The browser could not run that command.')
  }
}
