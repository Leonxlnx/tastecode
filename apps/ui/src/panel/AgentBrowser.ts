/**
 * The agent's browser in the window. The agent of the chat on screen uses the right panel's
 * Browser while you watch: the engine hands its commands over (`browser.command`), the
 * panel opens on the agent's own Browser tab (the one with its page, else an empty one, else a
 * new one; never one the user has a page in, RightPanel.tsx `agentTab`), and that Browser
 * runs each command in its page and answers (`browser.answer`). A bar under the
 * address says the agent is using it, with Stop, which ends what it's doing and refuses the
 * rest of its turn; the bar stays a few seconds after a command, so a run of them reads as
 * one use.
 *
 * As the classic client did it (apps/web `agent-browser-executor.ts`, `WorkspaceBrowser.tsx`,
 * `WorkspacePanel.tsx`): a click or typing runs in a JavaScript world of TasteCode's own on
 * the page, which the page can't tamper with; an agent never types into a password or
 * payment field; a screenshot is drawn at the page's CSS width on white.
 *
 * The agent's pages run in a session of their own (apps/desktop `embedded-browser.ts`,
 * AGENT_BROWSER_PARTITION): never the user's sign-ins, site data, extensions or permissions;
 * every permission refused, every download dropped. Every read and action of a command goes
 * through the desktop shell, which refuses it for any tab that isn't in that session
 * (apps/desktop `agent-browser-access.ts`). A page in the user's session is never the agent's:
 * a command other than open or navigate is refused while the Browser shows one, and an agent
 * never learns its address, title or text. An agent's open starts a new empty page in its own
 * session and the shell loads the address there. Nothing an agent asks ever runs in the user's
 * session.
 *
 * Only the desktop app drives it: a plain browser's iframe can't be scripted across sites.
 */
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import type {
  AgentBrowserAnswer,
  AgentBrowserCommand,
  AgentBrowserConsoleEntry,
} from '@yolren/contracts'
import { useChatInfo, useCurrentChat } from '../chat/store'
import { host } from '../host'
import { PRODUCT_NAME } from '../product'

// Holds the window's state: a hot update would start it over and lose the agent's command.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/* ---------- The desktop shell's calls ---------- */

/** What the shell runs on an agent's page, after checking it is in the agent's session. */
export type AgentAct = (
  | { kind: 'page' }
  | { kind: 'settled' }
  | { kind: 'script'; code: string }
  | { kind: 'capture' }
  | { kind: 'load'; url: string }
) & { commandId?: string }

type AgentShell = {
  setAgentBrowserGuest?: (webContentsId: number, driven: boolean) => Promise<void>
  agentBrowserIsolated?: (
    webContentsId: number,
    code: string,
    commandId?: string,
  ) => Promise<unknown>
  agentBrowserAct?: (webContentsId: number, act: AgentAct) => Promise<unknown>
  cancelAgentBrowser?: (commandId: string) => Promise<void>
}

const COMMAND_CANCELLED = 'The browser command was cancelled.'

/** Which of the Browser's two sessions a tab's page runs in. */
export type BrowserSessionKind = 'user' | 'agent'

/**
 * The <webview> partition attribute for each kind. The shell decides: only the agent's value
 * gives the agent's session, anything else the user's (apps/desktop `guestPartition`).
 */
export const SESSION_PARTITION: Record<BrowserSessionKind, string> = {
  user: 'persist:yolren-browser',
  agent: 'agent',
}

/** The shell's bridge (`window.harness`, apps/desktop `preload.ts`), read through a local
    type: the engine loads the classic client's bridge module, which declares its own. */
function shell(): AgentShell | undefined {
  const bridge: unknown = (globalThis as { harness?: unknown }).harness
  return typeof bridge === 'object' && bridge !== null ? (bridge as AgentShell) : undefined
}

/** A shell call's error as the agent reads it: without Electron's "Error invoking remote
    method '…': Error: " wrapping, so a failed load reads as Chromium's words. */
export function shellError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  return new Error(message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ''))
}

/** An agent can drive this window's Browser: the desktop app's <webview> and the shell's
    two calls are there, and the engine hears the server. */
export function agentCanDrive(): boolean {
  const calls = shell()
  return (
    host.available &&
    host.engine &&
    typeof calls?.setAgentBrowserGuest === 'function' &&
    typeof calls.agentBrowserIsolated === 'function' &&
    typeof calls.agentBrowserAct === 'function'
  )
}

/* ---------- Running one command ---------- */

/** Where an agent's page is, its title, and the alert and confirm boxes it showed since the
    last answer (none is ever shown to anyone, apps/desktop `agent-browser-dialogs.ts`). */
export type AgentPage = {
  url: string
  title: string
  dialogs?: { kind: 'alert' | 'confirm'; text: string }[]
}

/** The parts of a page the agent's commands use. */
export type AgentGuest = {
  loadURL(url: string): Promise<void>
  page(): Promise<AgentPage>
  /** The same after a click, once a navigation it started has committed; an empty address when
      that did not happen in time (the server then treats the site as unknown). */
  settledPage(): Promise<AgentPage>
  /** Runs in the page's own world: what it returns is the page's word, which may lie. */
  executeJavaScript(code: string): Promise<unknown>
  /** Runs in TasteCode's own world on the same page, where the page can't replace
      querySelector, property descriptors or labels. The field check and typing run here. */
  executeIsolated(code: string): Promise<unknown>
  /** The visible page as a PNG data URL. */
  capturePng(): Promise<string>
}

/** Scales a PNG data URL to at most a width (exactly that width with `exact`): its base64. */
export type ScaleScreenshot = (dataUrl: string, width: number, exact?: boolean) => Promise<string>

/** A screenshot is drawn at the page's width in CSS pixels, and never wider than this. */
export const AGENT_SCREENSHOT_WIDTH = 1600

/**
 * A field an agent never types into: passwords and payment details. Checked in the page, on
 * the element the selector names, by type, autocomplete hint and the words that label it.
 * "card" counts as a word of its own (card_number, paymentCardNumber, Card holder), not as
 * part of another word ("postcards", "scorecard"); camelCase is split into words first.
 * The classic client's check, word for word.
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

const REFUSED_FIELD = {
  password: `${PRODUCT_NAME} does not let an agent type into password or sign-in code fields.`,
  payment: `${PRODUCT_NAME} does not let an agent type into payment fields.`,
  missing: 'No element matches that selector.',
} as const

/** What the agent reads when there's no page to act on. */
export const NO_PAGE = 'No page of yours is open in the browser. Open one first.'
/** What it reads when the user took the Browser it was about to open its page in. */
export const USERS_PAGE = 'The user has a page open there now. Open yours again.'

/** What the agent reads of the boxes its page showed. */
const dialogWords = (dialogs: NonNullable<AgentPage['dialogs']>) =>
  dialogs
    .map(({ kind, text }) =>
      kind === 'alert'
        ? `The page showed a message: ${JSON.stringify(text)}`
        : `The page asked: ${JSON.stringify(text)} It was answered with Cancel, as every question of a page here is.`,
    )
    .join('\n')

/**
 * Runs one command on a page and answers it. Every refusal is an `ok: false` answer with a
 * reason the agent reads; nothing here leans on the engine's checks alone.
 */
export async function runAgentCommand(
  command: AgentBrowserCommand,
  guest: AgentGuest,
  consoleEntries: () => readonly AgentBrowserConsoleEntry[],
  scale: ScaleScreenshot,
  signal?: AbortSignal,
): Promise<AgentBrowserAnswer> {
  const refuse = (error: string): AgentBrowserAnswer => ({ id: command.id, ok: false, error })
  const checkActive = () => {
    if (signal?.aborted) throw new Error(COMMAND_CANCELLED)
  }
  const answered = ({ url, title, dialogs }: AgentPage) => ({
    id: command.id,
    ok: true as const,
    url,
    title,
    ...(dialogs?.length ? { text: dialogWords(dialogs) } : {}),
  })
  const page = async () => {
    checkActive()
    return answered(await guest.page())
  }
  try {
    checkActive()
    switch (command.action) {
      case 'open':
      case 'navigate': {
        if (!/^https?:\/\//i.test(command.url)) return refuse('That is not an http or https page.')
        await guest.loadURL(command.url)
        return await page()
      }
      case 'screenshot': {
        // A capture is in device pixels (twice the CSS pixels on a Retina screen) and a click
        // takes CSS pixels: drawn at the page's CSS width, a point read off the picture is
        // the point to click. A probe that fails leaves it at the limit.
        const cssWidth = await guest.executeIsolated('window.innerWidth').catch(() => undefined)
        checkActive()
        const measured = typeof cssWidth === 'number' && cssWidth >= 1
        const width = measured
          ? Math.min(AGENT_SCREENSHOT_WIDTH, Math.round(cssWidth))
          : AGENT_SCREENSHOT_WIDTH
        const pngData = await guest.capturePng()
        checkActive()
        const png = await scale(pngData, width, measured)
        return { ...(await page()), png }
      }
      case 'click': {
        // A DOM click from TasteCode's own world: native input events don't reach a page
        // whose window is in the background, which is where an agent often works.
        const target =
          command.selector === undefined
            ? `document.elementFromPoint(${command.x ?? 0}, ${command.y ?? 0})`
            : `document.querySelector(${JSON.stringify(command.selector)})`
        const outcome = await guest.executeIsolated(
          `(() => {
            const element = ${target}
            if (!element) return 'missing'
            // Found at a point it's in view already; scrolling would move it from the point.
            if (${command.selector !== undefined}) element.scrollIntoView({ block: 'center', inline: 'center' })
            // An icon's <svg> or <path> has no click(); its click bubbles to its button. A
            // chart reads where it was clicked, so a point click keeps the agent's position.
            if (typeof element.click === 'function') element.click()
            else element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window,
              clientX: ${command.x ?? 0}, clientY: ${command.y ?? 0} }))
            return 'ok'
          })()`,
        )
        checkActive()
        if (outcome !== 'ok') return refuse(REFUSED_FIELD.missing)
        return answered(await guest.settledPage())
      }
      case 'type': {
        const outcome = await guest.executeIsolated(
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
        checkActive()
        if (outcome !== 'ok')
          return refuse(
            REFUSED_FIELD[outcome as keyof typeof REFUSED_FIELD] ?? REFUSED_FIELD.missing,
          )
        return await page()
      }
      case 'scroll':
        await guest.executeJavaScript(`window.scrollBy(${command.dx}, ${command.dy})`)
        return await page()
      case 'read_text': {
        const text = await guest.executeJavaScript(
          command.selector === undefined
            ? `document.body ? document.body.innerText : ''`
            : `(document.querySelector(${JSON.stringify(command.selector)}) || {}).innerText ?? null`,
        )
        checkActive()
        if (typeof text !== 'string') return refuse(REFUSED_FIELD.missing)
        const at = await page()
        return { ...at, text: at.text ? `${at.text}\n\n${text}` : text }
      }
      case 'console': {
        const since = command.since ?? 0
        return {
          ...(await page()),
          console: consoleEntries().filter((entry) => entry.at >= since),
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return refuse(message || 'The browser could not run that command.')
  }
}

/**
 * Draws a PNG data URL at most a width wide (exactly that wide with `exact`, scaled up if
 * narrower), on white: a page without a background of its own captures transparent, which an
 * image viewer or a model shows as black. Its base64.
 */
export async function scalePng(dataUrl: string, width: number, exact = false): Promise<string> {
  const image = new Image()
  image.src = dataUrl
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = exact ? width : Math.min(width, image.naturalWidth)
  canvas.height = Math.round((image.naturalHeight * canvas.width) / image.naturalWidth)
  const context = canvas.getContext('2d')
  if (!context) return dataUrl.slice(dataUrl.indexOf(',') + 1)
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const scaled = canvas.toDataURL('image/png')
  return scaled.slice(scaled.indexOf(',') + 1)
}

/* ---------- The agent's use, as the window knows it ---------- */

/** The agent's use of the Browser, while the bar shows it. */
export type AgentUse = {
  /** The chat whose agent it is. */
  chat: string
  /** The command under way; none between commands. */
  command: AgentBrowserCommand | null
  /** Stop was pressed: the bar says so until it goes. */
  stopped: boolean
  /** The panel's Browser it is in (`BrowserHolds`): only that one runs the command and shows
      the bar. Missing in a window without a panel. */
  place?: string
}

/** The bar stays this long after a command, so a run of commands reads as one use. */
export const LINGER_MS = 4_000

let use: AgentUse | null = null
/** The command a Browser has taken to run, so a second one doesn't run it too. */
let taken: string | null = null
/** Active AbortControllers by command id so timeout, Stop, or tab close cancels in-flight waits and shell acts. */
const runningCommands = new Map<string, AbortController>()
let linger: ReturnType<typeof setTimeout> | undefined
/** The chat this window last said is on screen. */
let shownChat: string | null | undefined
const listeners = new Set<() => void>()

function beginCommand(id: string): AbortSignal {
  const controller = new AbortController()
  runningCommands.set(id, controller)
  return controller.signal
}

function finishCommand(id: string) {
  runningCommands.delete(id)
}

function cancelCommand(id: string) {
  const controller = runningCommands.get(id)
  if (controller) {
    runningCommands.delete(id)
    controller.abort()
  }
  void shell()
    ?.cancelAgentBrowser?.(id)
    ?.catch(() => undefined)
}
/**
 * Who brings the agent's Browser up when a command comes (the right panel) and says which it
 * is. `opens`: the command opens a page, so a Browser is found or made for it; null when the
 * agent has no page to act on.
 */
type BringUp = (opens: boolean) => string | null
const openers = new Set<BringUp>()

/** What a Browser of the panel has: no page, one of the user's, or one of the agent's. */
export type BrowserHolds = 'nothing' | BrowserSessionKind
/** By its place in the panel (window tab and panel tab); one not drawn yet has no page. */
const places = new Map<string, BrowserHolds>()
export const browserHolds = (place: string): BrowserHolds => places.get(place) ?? 'nothing'

/** A Browser says what it has, while it's drawn. */
export function useBrowserHolds(place: string | undefined, holds: BrowserHolds) {
  useEffect(() => {
    if (place === undefined) return
    places.set(place, holds)
    return () => void places.delete(place)
  }, [place, holds])
}

function set(next: AgentUse | null) {
  clearTimeout(linger)
  use = next
  for (const listener of listeners) listener()
}

/** Between commands: the bar stays a moment, then goes. */
function settle(stopped = false) {
  if (!use) return
  set({ ...use, command: null, stopped: use.stopped || stopped })
  linger = setTimeout(() => set(null), LINGER_MS)
}

host.on((message) => {
  if (message.type === 'browser.command') {
    const { command } = message
    const opens = command.action === 'open' || command.action === 'navigate'
    let place: string | null | undefined
    for (const bringUp of openers) place = bringUp(opens)
    // Nothing to act on: the panel stays as the user has it.
    if (place === null) {
      host.send({
        type: 'browser.answer',
        answer: { id: command.id, ok: false, error: NO_PAGE },
      })
      return
    }
    set({ chat: command.chat, command, stopped: false, ...(place ? { place } : {}) })
  } else if (message.type === 'browser.ended') {
    cancelCommand(message.id)
    if (use?.command?.id === message.id) settle()
  }
})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The agent's use of the Browser as it stands; null while the bar is away. */
export const useAgentUse = () => useSyncExternalStore(subscribe, () => use)

/** Tells the engine which chat is on screen (only when an agent can drive this Browser). */
export function showChat(chat: string | null) {
  if (chat === shownChat || !agentCanDrive()) return
  shownChat = chat
  // Another chat came up: what the bar said was the last one's.
  if (use && use.chat !== chat) {
    if (use.command) cancelCommand(use.command.id)
    set(null)
  }
  host.send({ type: 'browser.show', shown: chat })
}

/** A Browser takes the command to run it: false if another already has. */
export function takeCommand(id: string): boolean {
  if (use?.command?.id !== id || taken === id) return false
  taken = id
  return true
}

/** The answer to the command under way; one that comes late (stopped, ended) goes nowhere. */
export function answerAgent(answer: AgentBrowserAnswer) {
  if (use?.command?.id !== answer.id) return
  host.send({ type: 'browser.answer', answer })
  settle()
}

/**
 * The chat's turn ended: the bar goes now rather than lingering with its running mark and
 * Stop over a turn that's over (seen 2 s after "Worked for 4s", w19-gate-a G3-25). A command
 * still under way keeps it until its answer or the engine ends it.
 */
export function turnEnded(chat: string) {
  if (use?.chat === chat && !use.command) set(null)
}

/** Stop: the command under way ends, and the agent can't use the Browser again this turn. */
export function stopAgent() {
  if (!use || use.stopped) return
  if (use.command) cancelCommand(use.command.id)
  host.send({ type: 'browser.stop', chat: use.chat })
  settle(true)
}

/**
 * The right panel's part: it says which chat is on screen, and brings the agent's Browser up
 * when the agent sends a command (`bringUp`, opening the panel if it's shut).
 */
export function useAgentBrowserPanel(bringUp: BringUp) {
  const chat = useCurrentChat()
  useEffect(() => showChat(chat), [chat])
  // Whether the chat on screen has a turn under way (`since` is set from its start to its end);
  // a chat this window hasn't read yet says nothing.
  const info = useChatInfo(chat)
  const known = info !== null
  const working = Boolean(info?.since)
  const using = useAgentUse()
  useEffect(() => {
    if (chat && known && !working) turnEnded(chat)
  }, [chat, known, working, using])
  // The opener's identity changes every render: the latest one is called.
  const latest = useRef(bringUp)
  useEffect(() => {
    latest.current = bringUp
  })
  useEffect(() => {
    const call: BringUp = (opens) => latest.current(opens)
    openers.add(call)
    return () => void openers.delete(call)
  }, [])
}

/* ---------- A Browser running the agent's commands ---------- */

/** The part of Electron's <webview> the agent's commands use. */
export type AgentWebview = HTMLElement & {
  getWebContentsId(): number
}

type FailEvent = Event & {
  errorCode: number
  errorDescription: string
  validatedURL: string
  isMainFrame: boolean
}
type ConsoleEvent = Event & { level?: number | string; message?: string }

/** The console an agent reads: the newest entries, as the page logged them. */
const CONSOLE_KEPT = 200
const CONSOLE_LEVELS = ['debug', 'log', 'warn', 'error'] as const

function levelOf(raw: number | string | undefined): AgentBrowserConsoleEntry['level'] {
  if (typeof raw === 'number') return CONSOLE_LEVELS[raw] ?? 'log'
  if (raw === 'warning') return 'warn'
  return raw === 'error' || raw === 'debug' || raw === 'info' ? raw : 'log'
}

/** Waits for one of a view's events (or none, when `already` says it happened). */
function once(view: HTMLElement, name: string, already = false, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(new Error(COMMAND_CANCELLED))
  if (already) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      cleanup()
      resolve()
    }
    const abort = () => {
      cleanup()
      reject(new Error(COMMAND_CANCELLED))
    }
    const cleanup = () => {
      view.removeEventListener(name, done)
      signal?.removeEventListener('abort', abort)
    }
    view.addEventListener(name, done)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/** How long a new view may take before its page can be named. */
const ATTACH_WAIT_MS = 10_000

/**
 * Waits until a view has its page (its webContents id can be read). Electron dispatches
 * `did-attach` before it has stored the id its create call returns, so a read right after
 * that event can still throw "The WebView must be attached to the DOM..." (QA 2026-12-09:
 * the agent's first page loaded, but its open answered that error). So the id is read
 * again until it's there, not taken from the event.
 */
async function attached(view: AgentWebview, signal?: AbortSignal) {
  for (const started = Date.now(); ;) {
    if (signal?.aborted) throw new Error(COMMAND_CANCELLED)
    try {
      view.getWebContentsId()
      return
    } catch (error) {
      if (Date.now() - started >= ATTACH_WAIT_MS) throw error
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }, 25)
      const abort = () => {
        clearTimeout(timer)
        reject(new Error(COMMAND_CANCELLED))
      }
      signal?.addEventListener('abort', abort, { once: true })
    })
  }
}

/** The view's first page loading: done, or failed with Chromium's words. */
function loaded(view: HTMLElement, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject(new Error(COMMAND_CANCELLED))
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      off()
      resolve()
    }
    const fail = (e: Event) => {
      const failure = e as FailEvent
      // -3: given up for another load (the address changed under it).
      if (!failure.isMainFrame || failure.errorCode === -3) return
      off()
      reject(
        new Error(
          `${failure.errorDescription} (${failure.errorCode}) loading '${failure.validatedURL}'`,
        ),
      )
    }
    const abort = () => {
      off()
      reject(new Error(COMMAND_CANCELLED))
    }
    const off = () => {
      view.removeEventListener('did-stop-loading', done)
      view.removeEventListener('did-fail-load', fail)
      signal?.removeEventListener('abort', abort)
    }
    view.addEventListener('did-stop-loading', done)
    view.addEventListener('did-fail-load', fail)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/** The page an agent's new view starts on: the agent's address is loaded by the shell. */
export const AGENT_BLANK = 'about:blank'

/**
 * The Browser's part: while it's the tab up, it runs the agent's commands in its page, and
 * gives the bar what to show and Stop. `place`: which of the panel's Browsers it is (null for
 * one that is never the agent's: a Browser in a tab of its own). `hasPage`: a view (page) is mounted; `session`: which
 * session its page runs in; `mount`: changes whenever a new view (page) is mounted; `ready`:
 * its view has said dom-ready; `open`: opens a page as its address field would, in the
 * session named (a new view when the session changes). It is never told where a page is: an
 * agent learns the address of its own pages from the shell, which answers only for them.
 */
export function useAgentBrowser(pane: {
  active: boolean
  place?: string | null | undefined
  view: RefObject<HTMLElement | null>
  ready: RefObject<boolean>
  hasPage: boolean
  session: BrowserSessionKind
  mount: number
  open: (url: string, session: BrowserSessionKind) => void
}): { use: AgentUse | null; stop: () => void } {
  const use = useAgentUse()
  const { active, place, ready, hasPage, session, mount } = pane
  // Another of the panel's Browsers is the agent's.
  const mine = place !== null && (use?.place === undefined || use.place === place)
  const current = mine ? use : null
  // Electron's <webview>, typed where the agent's commands use it.
  const view = pane.view as RefObject<AgentWebview | null>
  const command = current?.command ?? null
  // The newest of what the pane gives, for a command that outlives a render.
  const latest = useRef(pane)
  useEffect(() => {
    latest.current = pane
  })
  /** The page's webContents the shell treats as the agent's now, its console, and owning chat. */
  const driven = useRef<number | undefined>(undefined)
  const logged = useRef<AgentBrowserConsoleEntry[]>([])
  const ownerChat = useRef<string | null>(null)
  const runningId = useRef<string | null>(null)
  /** Called once a view in the agent's session is mounted. */
  const mounted = useRef<((view: AgentWebview) => void) | null>(null)

  const release = () => {
    const id = driven.current
    driven.current = undefined
    if (id !== undefined)
      void shell()
        ?.setAgentBrowserGuest?.(id, false)
        .catch(() => undefined)
  }
  // The shell refuses this for a page that isn't in the agent's session.
  const drive = async (target: AgentWebview) => {
    const id = target.getWebContentsId()
    if (driven.current === id) return id
    release()
    await shell()?.setAgentBrowserGuest?.(id, true)
    driven.current = id
    return id
  }

  // A view mounted in the agent's session, handed to the command waiting for it.
  useEffect(() => {
    if (hasPage && session === 'agent' && view.current) mounted.current?.(view.current)
  }, [hasPage, session, mount, view])

  // The page's console, kept for this agent view across commands and bar lingers; never a page
  // in the user's session. Cleared only when the view changes, closes, or another chat owns it.
  useEffect(() => {
    const target = view.current
    if (!hasPage || session !== 'agent' || place === null || !target) return
    const onConsole = (e: Event) => {
      const { level, message } = e as ConsoleEvent
      const entries = logged.current
      entries.push({ level: levelOf(level), text: (message ?? '').slice(0, 2_000), at: Date.now() })
      if (entries.length > CONSOLE_KEPT) entries.splice(0, entries.length - CONSOLE_KEPT)
    }
    target.addEventListener('console-message', onConsole)
    return () => {
      target.removeEventListener('console-message', onConsole)
      logged.current = []
      ownerChat.current = null
      release()
    }
  }, [hasPage, session, mount, view, place])

  // The agent done with it (the bar gone): release only the shell's driven mark, keeping the
  // view's console log intact; clear the log if another chat takes over the pane.
  useEffect(() => {
    if (!current) {
      release()
      return
    }
    if (ownerChat.current !== null && ownerChat.current !== current.chat) {
      logged.current = []
    }
    ownerChat.current = current.chat
  }, [current])
  const up = useRef(false)
  useEffect(() => {
    up.current = true
    return () => {
      up.current = false
      release()
      // Not when React only runs the effects a second time (StrictMode, in development).
      queueMicrotask(() => {
        const id = runningId.current
        if (up.current || !id) return
        // The agent waits for an answer, and nobody else gives one once this Browser is gone.
        answerAgent({ id, ok: false, error: 'The Browser tab was closed.' })
        cancelCommand(id)
      })
    }
  }, [])

  // The command, run once by the Browser that's up.
  useEffect(() => {
    if (!active || !command || !takeCommand(command.id)) return
    const signal = beginCommand(command.id)
    runningId.current = command.id
    if (ownerChat.current !== null && ownerChat.current !== command.chat) {
      logged.current = []
    }
    ownerChat.current = command.chat
    const run = async (): Promise<AgentBrowserAnswer | null> => {
      if (signal.aborted) return null
      const refuse = (error: string): AgentBrowserAnswer => ({ id: command.id, ok: false, error })
      const calls = shell()
      const isolatedCall = calls?.agentBrowserIsolated
      const actCall = calls?.agentBrowserAct
      if (!isolatedCall || !actCall) return refuse('This window has no browser an agent can use.')
      const isolated = (id: number, code: string) => {
        if (signal.aborted) return Promise.reject(new Error(COMMAND_CANCELLED))
        return isolatedCall(id, code, command.id).catch((error: unknown) => {
          throw shellError(error)
        })
      }
      const act = (id: number, request: AgentAct) => {
        if (signal.aborted) return Promise.reject(new Error(COMMAND_CANCELLED))
        return actCall(id, { ...request, commandId: command.id }).catch((error: unknown) => {
          throw shellError(error)
        })
      }
      const now = latest.current
      let target = now.hasPage && now.session === 'agent' ? view.current : null
      if (!target) {
        // No page of the agent's (none, or the user's own in the user's session, which an agent
        // never reads, reloads, replaces or learns the address of): only open and navigate get a page,
        // a new empty one in the agent's session. Its address is loaded by the shell below,
        // which refuses a page that isn't in the agent's session.
        if (command.action !== 'open' && command.action !== 'navigate') return refuse(NO_PAGE)
        if (!/^https?:\/\//i.test(command.url)) return refuse('That is not an http or https page.')
        // The user opened a page here in the meantime: it is his, and stays.
        if (now.hasPage) return refuse(USERS_PAGE)
        const arrived = new Promise<AgentWebview>((resolve, reject) => {
          const onMounted = (el: AgentWebview) => {
            signal.removeEventListener('abort', onAbort)
            resolve(el)
          }
          const onAbort = () => {
            if (mounted.current === onMounted) mounted.current = null
            reject(new Error(COMMAND_CANCELLED))
          }
          mounted.current = onMounted
          signal.addEventListener('abort', onAbort, { once: true })
        })
        now.open(AGENT_BLANK, 'agent')
        target = await arrived
        mounted.current = null
        await Promise.all([attached(target, signal), loaded(target, signal)])
      } else {
        await once(target, 'dom-ready', ready.current === true, signal)
      }
      if (signal.aborted) return null
      const id = await drive(target)
      if (signal.aborted) return null
      return runAgentCommand(
        command,
        {
          loadURL: async (url) => void (await act(id, { kind: 'load', url })),
          page: async () => (await act(id, { kind: 'page' })) as AgentPage,
          settledPage: async () => (await act(id, { kind: 'settled' })) as AgentPage,
          executeJavaScript: (code) => act(id, { kind: 'script', code }),
          executeIsolated: (code) => isolated(id, code),
          capturePng: async () => (await act(id, { kind: 'capture' })) as string,
        },
        () => logged.current,
        scalePng,
        signal,
      )
    }
    void run()
      .catch((error: unknown): AgentBrowserAnswer | null => {
        if (signal.aborted) return null
        return {
          id: command.id,
          ok: false,
          error:
            (error instanceof Error ? error.message : String(error)) ||
            'The browser could not run that command.',
        }
      })
      .then((answer) => {
        finishCommand(command.id)
        if (runningId.current === command.id) runningId.current = null
        if (answer && !signal.aborted) answerAgent(answer)
      })
  }, [active, command, view, ready])

  return { use: current, stop: stopAgent }
}
