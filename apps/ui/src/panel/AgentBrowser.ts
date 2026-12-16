/**
 * The agent's browser in the window. The agent of the chat on screen uses the right panel's
 * Browser while you watch: the engine hands its commands over (`browser.command`), the
 * panel opens on its Browser tab (the first one, made if there's none), and the Browser
 * that's up runs each command in its page and answers (`browser.answer`). A bar under the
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
 *
 * An outline (`snapshot`) gives each usable element a reference that click, type, wait and
 * press take; the references live in TasteCode's own world on the agent's page, so they never
 * exist for a page in the user's session either.
 */
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import type {
  AgentBrowserAnswer,
  AgentBrowserCommand,
  AgentBrowserConsoleEntry,
} from '@yolren/contracts'
import { useCurrentChat } from '../chat/store'
import { host } from '../host'
import { PRODUCT_NAME } from '../product'

// Holds the window's state: a hot update would start it over and lose the agent's command.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/* ---------- The desktop shell's calls ---------- */

/** What the shell runs on an agent's page, after checking it is in the agent's session. */
export type AgentAct =
  | { kind: 'page' }
  | { kind: 'script'; code: string }
  | { kind: 'capture' }
  | { kind: 'load'; url: string }
  | { kind: 'key'; key: string; modifiers: KeyModifier[] }

type AgentShell = {
  setAgentBrowserGuest?: (webContentsId: number, driven: boolean) => Promise<void>
  agentBrowserIsolated?: (webContentsId: number, code: string) => Promise<unknown>
  agentBrowserAct?: (webContentsId: number, act: AgentAct) => Promise<unknown>
}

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

/** The parts of a page the agent's commands use. */
export type AgentGuest = {
  loadURL(url: string): Promise<void>
  /** Where the page is now and its title. */
  page(): Promise<{ url: string; title: string }>
  /** Runs in the page's own world: what it returns is the page's word, which may lie. */
  executeJavaScript(code: string): Promise<unknown>
  /** Runs in TasteCode's own world on the same page, where the page can't replace
      querySelector, property descriptors or labels. The field check and typing run here. */
  executeIsolated(code: string): Promise<unknown>
  /** The visible page as a PNG data URL. */
  capturePng(): Promise<string>
  /** A real key press on the page's focused element (the shell sends it). */
  pressKey(key: string, modifiers: KeyModifier[]): Promise<void>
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

/** What the agent reads for a reference that no longer names an element on the page. */
export const staleRef = (ref: string) =>
  `The reference ${ref} is stale: the page changed since the snapshot. Take a new browser_snapshot.`

/** A snapshot's outline is cut at this many characters, with a note saying so. */
export const SNAPSHOT_MAX = 12_000
/** How long a wait lasts when the agent names no time, and how often it looks. */
export const WAIT_DEFAULT_MS = 10_000
const WAIT_POLL_MS = 250

/**
 * The references of the agent's outlines, kept in TasteCode's own world on the page (the page
 * can't see or change them). A reference names one element for as long as that element is on
 * the page; a new document (the page changed) starts empty, so an old reference reads as stale.
 * An element keeps its reference across snapshots, and a reference is never given again.
 */
const REFS = `(globalThis.__agentRefs ??= { n: 0, byRef: new Map(), byEl: new WeakMap() })`

/** The element a reference names, or 'stale'. */
const byRef = (ref: string) =>
  `((refs) => { const element = refs.byRef.get(${JSON.stringify(ref)}); return element && element.isConnected ? element : 'stale' })(${REFS})`

/** The element a command names by reference or selector (null: none matches; 'stale'). */
function targetOf(command: { ref?: string; selector?: string }): string {
  if (command.ref !== undefined) return byRef(command.ref)
  if (command.selector !== undefined)
    return `document.querySelector(${JSON.stringify(command.selector)})`
  return 'document.activeElement'
}

/**
 * The outline of the page, run in TasteCode's own world: headings, and every visible element an
 * agent can click or type into with its role, name, value and reference. A password or payment
 * field shows no value. Frames of the same site are outlined under their frame; another site's
 * frame is named and not entered. Cut at `max` characters, with a note.
 */
const SNAPSHOT_SCRIPT = `((max, sensitive) => {
  const refs = ${REFS}
  for (const [ref, element] of refs.byRef) if (!element.isConnected) refs.byRef.delete(ref)
  const lines = []
  let size = 0
  let cut = 0
  let visited = 0
  const emit = (depth, line) => {
    const text = '  '.repeat(depth) + '- ' + line
    if (cut > 0 || size + text.length + 1 > max) { cut++; return }
    lines.push(text)
    size += text.length + 1
  }
  const clip = (value, n = 80) => {
    const text = String(value ?? '').replace(/\\s+/g, ' ').trim()
    return text.length > n ? text.slice(0, n - 1) + '\\u2026' : text
  }
  const TAG_ROLE = { BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button' }
  const INPUT_ROLE = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button',
    reset: 'button', image: 'button', range: 'slider', search: 'searchbox', file: 'file', color: 'button' }
  const USABLE = new Set(['link', 'button', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio',
    'slider', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'spinbutton',
    'file', 'treeitem'])
  const VALUED = new Set(['textbox', 'searchbox', 'combobox', 'slider', 'spinbutton'])
  const roleOf = (element) => {
    const explicit = element.getAttribute('role')
    if (explicit) return explicit.trim().split(/\\s+/)[0]
    const tag = element.tagName
    if (/^H[1-6]$/.test(tag)) return 'heading'
    if (tag === 'A') return element.hasAttribute('href') ? 'link' : null
    if (tag === 'INPUT') {
      const type = String(element.type || 'text').toLowerCase()
      return type === 'hidden' ? null : INPUT_ROLE[type] || 'textbox'
    }
    if (element.isContentEditable && !(element.parentElement && element.parentElement.isContentEditable))
      return 'textbox'
    return TAG_ROLE[tag] || null
  }
  const nameOf = (element) => {
    const doc = element.ownerDocument
    const by = element.getAttribute('aria-labelledby')
    if (by) {
      const text = by.split(/\\s+/).map((id) => (doc.getElementById(id) || {}).textContent || '').join(' ')
      if (text.trim()) return clip(text)
    }
    const label = element.getAttribute('aria-label')
    if (label && label.trim()) return clip(label)
    if (element.labels && element.labels.length)
      return clip([...element.labels].map((each) => each.textContent).join(' '))
    if (element.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(element.type)) return clip(element.value)
    if (element.tagName !== 'INPUT' && element.tagName !== 'TEXTAREA' && element.tagName !== 'SELECT') {
      const text = clip(element.innerText || element.textContent)
      if (text) return text
      const image = element.querySelector('img[alt]')
      if (image) return clip(image.getAttribute('alt'))
    }
    return clip(element.getAttribute('alt') || element.getAttribute('title') || element.getAttribute('placeholder'))
  }
  const visible = (element) => {
    if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('inert')) return false
    return typeof element.checkVisibility === 'function'
      ? element.checkVisibility({ visibilityProperty: true }) || getComputedStyle(element).display === 'contents'
      : true
  }
  const refOf = (element) => {
    let ref = refs.byEl.get(element)
    if (!ref || refs.byRef.get(ref) !== element) {
      ref = 'e' + ++refs.n
      refs.byEl.set(element, ref)
      refs.byRef.set(ref, element)
    }
    return ref
  }
  const describe = (element, role) => {
    let line = role + ' ' + JSON.stringify(nameOf(element))
    if (role === 'heading') {
      const level = /^H([1-6])$/.exec(element.tagName)
      return line + (level ? ' [h' + level[1] + ']' : '')
    }
    if (VALUED.has(role)) {
      if (sensitive(element) !== 'ok') line += ' [protected]'
      else if (element.tagName === 'SELECT') {
        const chosen = element.selectedOptions && element.selectedOptions[0]
        if (chosen) line += ' = ' + JSON.stringify(clip(chosen.textContent))
      } else if ('value' in element && element.value !== '') line += ' = ' + JSON.stringify(clip(element.value))
      else if (element.isContentEditable && element.textContent) line += ' = ' + JSON.stringify(clip(element.textContent))
    }
    if (element.checked === true || element.getAttribute('aria-checked') === 'true') line += ' [checked]'
    if (element.getAttribute('aria-expanded') === 'true') line += ' [expanded]'
    if (element.disabled === true || element.getAttribute('aria-disabled') === 'true') line += ' [disabled]'
    return line + ' [' + refOf(element) + ']'
  }
  const walk = (parent, depth) => {
    for (const element of parent.children || []) {
      if (++visited > 60000) { cut++; return }
      const tag = element.tagName
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE' || tag === 'NOSCRIPT') continue
      if (!visible(element)) continue
      if (tag === 'IFRAME' || tag === 'FRAME') {
        let doc = null
        try { doc = element.contentDocument } catch {}
        const source = JSON.stringify(clip(element.src || element.getAttribute('src') || 'about:blank', 120))
        if (doc && doc.body) {
          emit(depth, 'frame ' + source)
          walk(doc.body, depth + 1)
        } else emit(depth, 'frame ' + source + ' (another site: not outlined)')
        continue
      }
      const role = roleOf(element)
      if (role === 'heading' || USABLE.has(role)) emit(depth, describe(element, role))
      if (tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'INPUT') continue
      if (element.shadowRoot) walk(element.shadowRoot, depth)
      walk(element, depth)
    }
  }
  if (document.body) walk(document.body, 0)
  if (lines.length === 0 && cut === 0) return '(no headings or usable elements on this page)'
  return lines.join('\\n') + (cut > 0 ? '\\n[cut at ' + max + ' characters: ' + cut + ' more not listed. Use browser_read_text with a selector, or a selector in the other tools, for the rest.]' : '')
})`

/** What a wait looks for, run in TasteCode's own world: true when it is there, or 'stale'. */
function waitProbe(command: { text?: string; selector?: string; ref?: string }): string {
  if (command.text !== undefined)
    return `(() => { const body = document.body; return !!body && (body.innerText || body.textContent || '').includes(${JSON.stringify(command.text)}) })()`
  if (command.selector !== undefined)
    return `document.querySelector(${JSON.stringify(command.selector)}) !== null`
  if (command.ref !== undefined)
    return `((element) => element === 'stale' ? 'stale' : true)(${byRef(command.ref)})`
  // Settled: loaded, and the same size twice in a row.
  return `(() => {
    const refs = ${REFS}
    const body = document.body
    const size = document.getElementsByTagName('*').length + ':' + (body ? (body.innerText || body.textContent || '').length : 0)
    const same = refs.settle === size
    refs.settle = size
    return document.readyState === 'complete' && same
  })()`
}

export type KeyModifier = 'control' | 'shift' | 'alt' | 'meta'
const MODIFIERS: Record<string, KeyModifier> = {
  ctrl: 'control',
  control: 'control',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
  meta: 'meta',
  cmd: 'meta',
  command: 'meta',
  win: 'meta',
  super: 'meta',
}
const KEYS: Record<string, string> = {
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  space: 'Space',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  ...Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`f${n + 1}`, `F${n + 1}`])),
}

/** "ctrl+shift+a" as the shell takes it; undefined for a key it doesn't know. */
export function parseKey(chord: string): { key: string; modifiers: KeyModifier[] } | undefined {
  const parts = chord.trim() === '+' ? ['+'] : chord.split('+').map((part) => part.trim())
  const last = parts.pop()
  if (!last) return undefined
  const modifiers = new Set<KeyModifier>()
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()]
    if (!modifier) return undefined
    modifiers.add(modifier)
  }
  const key = KEYS[last.toLowerCase()] ?? ([...last].length === 1 ? last : undefined)
  if (!key) return undefined
  return { key, modifiers: [...modifiers] }
}

/**
 * Runs one command on a page and answers it. Every refusal is an `ok: false` answer with a
 * reason the agent reads; nothing here leans on the engine's checks alone.
 */
export async function runAgentCommand(
  command: AgentBrowserCommand,
  guest: AgentGuest,
  consoleEntries: () => readonly AgentBrowserConsoleEntry[],
  scale: ScaleScreenshot,
): Promise<AgentBrowserAnswer> {
  const refuse = (error: string): AgentBrowserAnswer => ({ id: command.id, ok: false, error })
  const page = async () => ({ id: command.id, ok: true as const, ...(await guest.page()) })
  try {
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
        const measured = typeof cssWidth === 'number' && cssWidth >= 1
        const width = measured
          ? Math.min(AGENT_SCREENSHOT_WIDTH, Math.round(cssWidth))
          : AGENT_SCREENSHOT_WIDTH
        const png = await scale(await guest.capturePng(), width, measured)
        return { ...(await page()), png }
      }
      case 'click': {
        // A DOM click from TasteCode's own world: native input events don't reach a page
        // whose window is in the background, which is where an agent often works.
        const named = command.ref !== undefined || command.selector !== undefined
        const target = named
          ? targetOf(command)
          : `document.elementFromPoint(${command.x ?? 0}, ${command.y ?? 0})`
        const outcome = await guest.executeIsolated(
          `(() => {
            const element = ${target}
            if (element === 'stale') return 'stale'
            if (!element) return 'missing'
            // Found at a point it's in view already; scrolling would move it from the point.
            if (${named}) element.scrollIntoView({ block: 'center', inline: 'center' })
            // An icon's <svg> or <path> has no click(); its click bubbles to its button. A
            // chart reads where it was clicked, so a point click keeps the agent's position.
            if (typeof element.click === 'function') element.click()
            else element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window,
              clientX: ${command.x ?? 0}, clientY: ${command.y ?? 0} }))
            return 'ok'
          })()`,
        )
        if (outcome === 'stale') return refuse(staleRef(command.ref ?? ''))
        if (outcome !== 'ok') return refuse(REFUSED_FIELD.missing)
        return await page()
      }
      case 'type': {
        if (command.ref === undefined && command.selector === undefined)
          return refuse('Name the field with a ref or a selector.')
        const outcome = await guest.executeIsolated(
          `(() => {
            const element = ${targetOf(command)}
            if (element === 'stale') return 'stale'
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
        if (outcome === 'stale') return refuse(staleRef(command.ref ?? ''))
        if (outcome !== 'ok')
          return refuse(
            REFUSED_FIELD[outcome as keyof typeof REFUSED_FIELD] ?? REFUSED_FIELD.missing,
          )
        return await page()
      }
      case 'snapshot': {
        const text = await guest.executeIsolated(
          `${SNAPSHOT_SCRIPT}(${SNAPSHOT_MAX}, ${SENSITIVE_FIELD_CHECK})`,
        )
        if (typeof text !== 'string') return refuse('The page could not be outlined.')
        return { ...(await page()), text }
      }
      case 'wait': {
        const limit = command.timeoutMs ?? WAIT_DEFAULT_MS
        const probe = waitProbe(command)
        const started = Date.now()
        for (;;) {
          // A page between documents can't be asked: that counts as not there yet.
          const outcome = await guest.executeIsolated(probe).catch(() => false)
          if (outcome === 'stale') return refuse(staleRef(command.ref ?? ''))
          if (outcome === true) return await page()
          if (Date.now() - started >= limit) {
            const what =
              command.text !== undefined
                ? `the text ${JSON.stringify(command.text)} did not appear`
                : command.load
                  ? 'the page did not settle'
                  : 'no element matched'
            return refuse(`Waited ${Math.round(limit / 100) / 10} s: ${what}.`)
          }
          await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS))
        }
      }
      case 'press': {
        const chord = parseKey(command.key)
        if (!chord) return refuse(`Unknown key: ${command.key}.`)
        if (
          chord.key.toLowerCase() === 'v' &&
          chord.modifiers.some((modifier) => modifier === 'control' || modifier === 'meta')
        )
          return refuse(`${PRODUCT_NAME} does not let an agent paste: use browser_type.`)
        // A character typed into a password or payment field is typing: refused as browser_type is.
        const types =
          [...chord.key].length === 1 && !chord.modifiers.some((modifier) => modifier !== 'shift')
        const outcome = await guest.executeIsolated(
          `(() => {
            const element = ${targetOf(command)}
            if (element === 'stale') return 'stale'
            if (!element) return ${command.ref !== undefined || command.selector !== undefined ? "'missing'" : "'ok'"}
            if (${types}) {
              const verdict = (${SENSITIVE_FIELD_CHECK})(element)
              if (verdict === 'password' || verdict === 'payment') return verdict
            }
            if (${command.ref !== undefined || command.selector !== undefined}) {
              element.scrollIntoView({ block: 'center', inline: 'center' })
              if (typeof element.focus === 'function') element.focus()
            }
            return 'ok'
          })()`,
        )
        if (outcome === 'stale') return refuse(staleRef(command.ref ?? ''))
        if (outcome !== 'ok')
          return refuse(
            REFUSED_FIELD[outcome as keyof typeof REFUSED_FIELD] ?? REFUSED_FIELD.missing,
          )
        await guest.pressKey(chord.key, chord.modifiers)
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
        if (typeof text !== 'string') return refuse(REFUSED_FIELD.missing)
        return { ...(await page()), text }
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
}

/** The bar stays this long after a command, so a run of commands reads as one use. */
export const LINGER_MS = 4_000

let use: AgentUse | null = null
/** The command a Browser has taken to run, so a second one doesn't run it too. */
let taken: string | null = null
let linger: ReturnType<typeof setTimeout> | undefined
/** The chat this window last said is on screen. */
let shownChat: string | null | undefined
const listeners = new Set<() => void>()
/** Who brings the Browser up when a command comes (the right panel). */
const openers = new Set<() => void>()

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
    set({ chat: message.command.chat, command: message.command, stopped: false })
    for (const open of openers) open()
  } else if (message.type === 'browser.ended') {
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
  if (use && use.chat !== chat) set(null)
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

/** Stop: the command under way ends, and the agent can't use the Browser again this turn. */
export function stopAgent() {
  if (!use || use.stopped) return
  host.send({ type: 'browser.stop', chat: use.chat })
  settle(true)
}

/**
 * The right panel's part: it says which chat is on screen, and brings the Browser up when
 * the agent sends a command (`open`: the panel's way to open a tool, which lands on the
 * first Browser tab, opening the panel if it's shut).
 */
export function useAgentBrowserPanel(open: (tool: 'browser') => void) {
  const chat = useCurrentChat()
  useEffect(() => showChat(chat), [chat])
  // The opener's identity changes every render: the latest one is called.
  const latest = useRef(open)
  useEffect(() => {
    latest.current = open
  })
  useEffect(() => {
    const bringUp = () => latest.current('browser')
    openers.add(bringUp)
    return () => void openers.delete(bringUp)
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
function once(view: HTMLElement, name: string, already = false) {
  if (already) return Promise.resolve()
  return new Promise<void>((resolve) =>
    view.addEventListener(name, () => resolve(), { once: true }),
  )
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
async function attached(view: AgentWebview) {
  for (const started = Date.now(); ;) {
    try {
      view.getWebContentsId()
      return
    } catch (error) {
      if (Date.now() - started >= ATTACH_WAIT_MS) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/** The view's first page loading: done, or failed with Chromium's words. */
function loaded(view: HTMLElement) {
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
    const off = () => {
      view.removeEventListener('did-stop-loading', done)
      view.removeEventListener('did-fail-load', fail)
    }
    view.addEventListener('did-stop-loading', done)
    view.addEventListener('did-fail-load', fail)
  })
}

/** The page an agent's new view starts on: the agent's address is loaded by the shell. */
export const AGENT_BLANK = 'about:blank'

/**
 * The Browser's part: while it's the tab up, it runs the agent's commands in its page, and
 * gives the bar what to show and Stop. `hasPage`: a view (page) is mounted; `session`: which
 * session its page runs in; `mount`: changes whenever a new view (page) is mounted; `ready`:
 * its view has said dom-ready; `open`: opens a page as its address field would, in the
 * session named (a new view when the session changes). It is never told where a page is: an
 * agent learns the address of its own pages from the shell, which answers only for them.
 */
export function useAgentBrowser(pane: {
  active: boolean
  view: RefObject<HTMLElement | null>
  ready: RefObject<boolean>
  hasPage: boolean
  session: BrowserSessionKind
  mount: number
  open: (url: string, session: BrowserSessionKind) => void
}): { use: AgentUse | null; stop: () => void } {
  const current = useAgentUse()
  const { active, ready, hasPage, session, mount } = pane
  // Electron's <webview>, typed where the agent's commands use it.
  const view = pane.view as RefObject<AgentWebview | null>
  const command = current?.command ?? null
  // The newest of what the pane gives, for a command that outlives a render.
  const latest = useRef(pane)
  useEffect(() => {
    latest.current = pane
  })
  /** The page's webContents the shell treats as the agent's now, and its console. */
  const driven = useRef<number | undefined>(undefined)
  const logged = useRef<AgentBrowserConsoleEntry[]>([])
  /** Called once a view in the agent's session is mounted. */
  const mounted = useRef<((view: AgentWebview) => void) | null>(null)

  const release = () => {
    const id = driven.current
    driven.current = undefined
    logged.current = []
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

  // The page's console, kept while the agent uses this page; never a page in the user's session.
  useEffect(() => {
    const target = view.current
    if (!hasPage || session !== 'agent' || !target) return
    const onConsole = (e: Event) => {
      if (driven.current === undefined) return
      const { level, message } = e as ConsoleEvent
      const entries = logged.current
      entries.push({ level: levelOf(level), text: (message ?? '').slice(0, 2_000), at: Date.now() })
      if (entries.length > CONSOLE_KEPT) entries.splice(0, entries.length - CONSOLE_KEPT)
    }
    target.addEventListener('console-message', onConsole)
    return () => {
      target.removeEventListener('console-message', onConsole)
      release()
    }
  }, [hasPage, session, mount, view])

  // The agent done with it (the bar gone): the shell no longer counts it as driven.
  useEffect(() => {
    if (!current) release()
  }, [current])
  useEffect(() => release, [])

  // The command, run once by the Browser that's up.
  useEffect(() => {
    if (!active || !command || !takeCommand(command.id)) return
    const run = async (): Promise<AgentBrowserAnswer> => {
      const refuse = (error: string): AgentBrowserAnswer => ({ id: command.id, ok: false, error })
      const calls = shell()
      const isolatedCall = calls?.agentBrowserIsolated
      const actCall = calls?.agentBrowserAct
      if (!isolatedCall || !actCall) return refuse('This window has no browser an agent can use.')
      const isolated = (id: number, code: string) =>
        isolatedCall(id, code).catch((error: unknown) => {
          throw shellError(error)
        })
      const act = (id: number, request: AgentAct) =>
        actCall(id, request).catch((error: unknown) => {
          throw shellError(error)
        })
      const now = latest.current
      let target = now.hasPage && now.session === 'agent' ? view.current : null
      if (!target) {
        // No page of the agent's (none, or the user's own in the user's session, which an agent
        // never reads, reloads or learns the address of): only open and navigate get a page,
        // a new empty one in the agent's session. Its address is loaded by the shell below,
        // which refuses a page that isn't in the agent's session.
        if (command.action !== 'open' && command.action !== 'navigate') return refuse(NO_PAGE)
        if (!/^https?:\/\//i.test(command.url)) return refuse('That is not an http or https page.')
        const arrived = new Promise<AgentWebview>((resolve) => {
          mounted.current = resolve
        })
        now.open(AGENT_BLANK, 'agent')
        target = await arrived
        mounted.current = null
        const load = loaded(target)
        await attached(target)
        await load
      } else {
        await once(target, 'dom-ready', ready.current === true)
      }
      const id = await drive(target)
      return runAgentCommand(
        command,
        {
          loadURL: async (url) => void (await act(id, { kind: 'load', url })),
          page: async () => (await act(id, { kind: 'page' })) as { url: string; title: string },
          executeJavaScript: (code) => act(id, { kind: 'script', code }),
          executeIsolated: (code) => isolated(id, code),
          capturePng: async () => (await act(id, { kind: 'capture' })) as string,
          pressKey: async (key, modifiers) => void (await act(id, { kind: 'key', key, modifiers })),
        },
        () => logged.current,
        scalePng,
      )
    }
    void run()
      .catch((error: unknown): AgentBrowserAnswer => ({
        id: command.id,
        ok: false,
        error:
          (error instanceof Error ? error.message : String(error)) ||
          'The browser could not run that command.',
      }))
      .then(answerAgent)
  }, [active, command, view, ready])

  return { use: current, stop: stopAgent }
}
