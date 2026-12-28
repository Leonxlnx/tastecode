/**
 * The Mac's menu bar, from the page's side. Main draws it (apps/desktop/src/mac-menu.ts); what is
 * in it comes from here, as rows: the parts of the window that can do something each say what,
 * with the key that works now, what is on and what can't be done at the moment. A row picked up
 * there runs here. Nothing of this happens off a Mac, or in a plain browser.
 *
 * A part says its rows with `useMenuBar`, on every render; they are read a moment later, once
 * for all that changed, and sent only when they differ from what the bar has.
 */
import { useEffect, useRef } from 'react'
import { shellBridge } from '../../shell'

// Holds what the parts said outside React: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type Menu = 'app' | 'file' | 'edit' | 'view' | 'go' | 'chat' | 'agent' | 'window' | 'help'

export type Row =
  | 'line'
  /** A small grey title over the rows that follow. */
  | { title: string }
  | {
      /** Unique in the whole bar. */
      id: string
      label: string
      run: () => void
      /** The key that does it, as the app writes it on a Mac ("⇧⌘D"). */
      keys?: string | undefined
      /** Apple's symbol for it. */
      icon?: string | undefined
      /** Given for what is on or off. */
      on?: boolean | undefined
      off?: boolean | undefined
      /** Its key also works with another window of the app in front. */
      anywhere?: true
    }
  | { label: string; rows: Row[]; icon?: string | undefined; off?: boolean | undefined }

export type Menus = Partial<Record<Menu, Row[]>>

/** Who says rows: the window, the sidebar for the chat that's up, and that page's chat box. */
export type Part = 'window' | 'chat' | 'box'

const MENUS: readonly Menu[] = [
  'app',
  'file',
  'edit',
  'view',
  'go',
  'chat',
  'agent',
  'window',
  'help',
]
/** Whose rows come first in a menu that several have rows for. */
const orderIn = (menu: Menu): readonly Part[] =>
  menu === 'agent' ? ['box', 'window', 'chat'] : ['window', 'chat', 'box']

const parts = new Map<Part, () => Menus>()

const bridge = () => {
  const shell = shellBridge()
  return shell?.setMenuBar && shell.onMenuPick ? shell : undefined
}

/** Whether there is a menu bar to say anything to. */
export const hasMenuBar = () =>
  typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac') && !!bridge()

const NAMED: Record<string, string> = {
  Tab: 'Tab',
  Space: 'Space',
  'Page Up': 'PageUp',
  'Page Down': 'PageDown',
  '+': 'Plus',
}

/**
 * A key as the menus take it, from how the app writes it ("⇧⌘D" is "Shift+Command+D"); of two,
 * the last. A key without ⌘ is the menu's before it is the page's, and ⌃ with a letter is what a
 * terminal lives by: only the keys that step through the tabs are given away so.
 */
export function accelerator(keys: string | undefined): string | undefined {
  const last = keys?.split(/\s{2}or\s{2}/).at(-1) ?? ''
  const [, signs = '', name = ''] = /^([⌃⌥⇧⌘]+)(.+)$/u.exec(last) ?? []
  const key = NAMED[name] ?? (/^[A-Z0-9\-=[\]\\;',./`]$/.test(name) ? name : undefined)
  if (!key || (!signs.includes('⌘') && key !== 'Tab')) return undefined
  const held = [
    ['⌃', 'Control'],
    ['⌥', 'Alt'],
    ['⇧', 'Shift'],
    ['⌘', 'Command'],
  ].flatMap(([sign, word]) => (signs.includes(sign!) ? [word!] : []))
  return [...held, key].join('+')
}

const LONGEST = 64
/** A chat can be called a whole sentence; a menu as wide as the screen says no more. */
export const short = (text: string, most = LONGEST) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line
}

const SMALL = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with'])
/** A command as a Mac's menus write it: "Side chat" is "Side Chat". */
export const titled = (text: string) =>
  text
    .split(' ')
    .map((word, at) =>
      (at > 0 && SMALL.has(word)) || /[A-Z]/.test(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ')

/** With no chat box on the page there is no model to choose: its menus stay, grey. */
const NO_BOX: Row[] = [
  { label: 'Model', icon: 'cpu', rows: [], off: true },
  { label: 'Effort', icon: 'gauge.with.dots.needle.50percent', rows: [], off: true },
  { label: 'Mode', icon: 'hand.raised', rows: [], off: true },
]

/** The bar as the parts have it now. */
export function menusNow(): Menus {
  const said = new Map([...parts].map(([part, build]) => [part, build()]))
  const bar: Menus = {}
  for (const menu of MENUS) {
    const groups = orderIn(menu).flatMap((part) => {
      const rows = said.get(part)?.[menu] ?? (part === 'box' && menu === 'agent' ? NO_BOX : [])
      return rows.length ? [rows] : []
    })
    if (groups.length) bar[menu] = groups.flatMap((rows, at) => (at ? ['line', ...rows] : rows))
  }
  return bar
}

/** Set while new keys are being pressed for a shortcut: the menus leave every key to the page. */
let keysHeld = 0

/** As long as main takes an id: of a folder deeper than that, or a whole script, no row. */
const LONGEST_ID = 700

/** The rows as they are sent: words and marks, no functions. */
function plain(row: Row): Record<string, unknown>[] {
  if (row === 'line') return [{ line: true }]
  if ('title' in row) return [{ title: short(row.title) || 'Untitled' }]
  if ('id' in row && row.id.length > LONGEST_ID) return []
  const { label, icon, off } = row
  const said = {
    label: short(label) || 'Untitled',
    ...(icon ? { icon } : {}),
    ...(off ? { off: true } : {}),
  }
  if ('rows' in row) return [{ ...said, rows: row.rows.flatMap(plain) }]
  const key = keysHeld ? undefined : accelerator(row.keys)
  return [
    {
      ...said,
      id: row.id,
      ...(key ? { key } : {}),
      ...(row.on === undefined ? {} : { on: row.on }),
      ...(row.anywhere ? { anywhere: true } : {}),
    },
  ]
}

export const plainMenus = (menus: Menus) =>
  Object.fromEntries(Object.entries(menus).map(([menu, rows]) => [menu, rows.flatMap(plain)]))

let sent = ''
let timer: ReturnType<typeof setTimeout> | undefined
/** Picked before what it does was there (the window was only just opening): run once it is. */
let early: { id: string; until: number }[] = []
const EARLY_MS = 8_000
const SETTLE_MS = 120

function find(rows: readonly Row[], id: string): (() => void) | undefined {
  for (const row of rows) {
    if (row === 'line' || 'title' in row) continue
    if ('rows' in row) {
      const inside = find(row.rows, id)
      if (inside) return inside
    } else if (row.id === id) return row.off ? () => {} : row.run
  }
  return undefined
}

const doing = (id: string) =>
  Object.values(menusNow())
    .map((rows) => find(rows, id))
    .find((run) => run)

/** Runs a row of the bar by its id. */
export function pickRow(id: string) {
  const run = doing(id)
  if (run) run()
  else early.push({ id, until: Date.now() + EARLY_MS })
}

function send() {
  timer = undefined
  const bar = plainMenus(menusNow())
  const text = JSON.stringify(bar)
  if (text !== sent) {
    sent = text
    bridge()?.setMenuBar?.(bar)
  }
  const waiting = early.filter((one) => one.until > Date.now())
  early = []
  for (const { id } of waiting) pickRow(id)
}

/** Something the bar shows may have changed. */
function touch() {
  timer ??= setTimeout(send, SETTLE_MS)
}

let hearing = false
/** The picks are heard for as long as the page is there: a part of the window may come and go. */
function hear() {
  if (hearing) return
  hearing = true
  bridge()?.onMenuPick?.(pickRow)
}

/**
 * Says a part's rows of the menu bar, while `on`. `build` is called later and again (as a row is
 * picked), always the newest: it costs nothing to say it anew on every render.
 */
export function useMenuBar(part: Part, build: () => Menus, on = true) {
  const newest = useRef(build)
  useEffect(() => {
    newest.current = build
    if (on && hasMenuBar()) touch()
  })
  useEffect(() => {
    if (!on || !hasMenuBar()) return
    const mine = () => newest.current()
    parts.set(part, mine)
    hear()
    touch()
    return () => {
      // The next page's box may have said its rows before this one's goes.
      if (parts.get(part) === mine) parts.delete(part)
      touch()
    }
  }, [part, on])
}

/** Leaves every key to the page until the returned function is called (Settings › Keyboard
    shortcuts, while it waits for the new keys of a shortcut). */
export function holdMenuKeys(): () => void {
  if (!hasMenuBar()) return () => {}
  keysHeld += 1
  // At once: the next press may be the one.
  clearTimeout(timer)
  send()
  let held = true
  return () => {
    if (!held) return
    held = false
    keysHeld -= 1
    touch()
  }
}

/** Asks on the window's own sheet; false where there is none. */
export const askOnSheet = async (question: { message: string; detail: string; verb: string }) =>
  (await shellBridge()?.askOnSheet?.(question)) ?? false
