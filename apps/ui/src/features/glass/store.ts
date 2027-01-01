/**
 * The window as glass (Settings › Appearance › Glass): what is behind it shines through the sidebar and
 * the frame. Only the desktop shell can change the window, it says whether the system draws such a
 * window at all and keeps the choice; this side lets the page be seen through once the window is.
 *
 * How much of the page's own colour lies over it is worked out as it is over a picture (backdrop/veil.ts),
 * for a picture that could be anything: nobody knows what is behind the window. The sheet with it is kept,
 * so that public/theme-start.js can put it on the page before anything is drawn.
 */
import { useSyncExternalStore } from 'react'
import type { WindowGlass } from '@yolren/contracts'
import type { Look } from '../../theme'
import { isMainWindow } from '../../windowKind'
import { css, paperOf } from '../backdrop/store'
import { veilOf, type Tone } from '../backdrop/veil'
import { onThemes } from '../themes/store'
import '../../styles/features/glass.css'

/** White and black and anything between may be behind the window. */
const ANYTHING: Tone = { bright: 255, dark: 0, busy: 0, mean: [128, 128, 128] }

const SHEET_KEY = 'yolren.glass.sheet'
const SHEET_ID = 'yl-glass'
/** The window changes at the latest now, also where nothing is drawn. */
const LEAVES_AT_MOST_MS = 1000

const NONE: WindowGlass = { on: false, can: 'no' }
let glass = NONE
const listeners = new Set<() => void>()
export const glassNow = () => glass
const onGlass = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const useGlass = () => useSyncExternalStore(onGlass, glassNow)
function tell(next: WindowGlass) {
  glass = next
  for (const listener of listeners) listener()
}

/** One look's ground over what is behind the window, and its quiet words, which are stronger there. */
export function glassOf(look: Look, paper = paperOf(look)) {
  const veil = veilOf(look, ANYTHING, paper, 0)
  return {
    ground: css(paper.ground, veil.ground),
    page: css(paper.page),
    soft: css(veil.soft),
    faint: css(veil.faint),
  }
}

export const glassSheet = () =>
  (['dark', 'light'] as const)
    .map((look) => {
      const { ground, soft, faint } = glassOf(look)
      return `:root[data-theme='${look}'] {\n  --gl-ground: ${ground};\n  --gl-soft: ${soft};\n  --gl-faint: ${faint};\n}\n`
    })
    .join('')

const write = (text: string | null) => {
  try {
    if (text === null) localStorage.removeItem(SHEET_KEY)
    else localStorage.setItem(SHEET_KEY, text)
  } catch {
    // It is worked out again at the next start.
  }
}

function draw() {
  const root = document.documentElement
  const shown = glass.on && glass.can === 'yes'
  const sheet = document.getElementById(SHEET_ID)
  if (!shown) {
    sheet?.remove()
    delete root.dataset['glass']
    write(null)
    return
  }
  const text = glassSheet()
  if (sheet) sheet.textContent = text
  else {
    const made = document.createElement('style')
    made.id = SHEET_ID
    made.textContent = text
    document.head.append(made)
  }
  root.dataset['glass'] = ''
  write(text)
}

function hear(next: WindowGlass) {
  tell(next)
  draw()
}

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()))

/** Until the ground is closed (styles/features/glass.css) and on the screen: on a busy computer that is
 * well after its time, and a window that changes before shows a frame with nothing behind the page. */
async function closed() {
  await frame()
  const ground = document.querySelector('.nd')
  await Promise.allSettled((ground?.getAnimations?.() ?? []).map((one) => one.finished))
  await frame()
  await frame()
}

let asked = 0
/** The window first and then the page, or the page first and then the window: never a hole between. */
export async function setGlass(on: boolean): Promise<void> {
  const bridge = window.yolren?.glass
  if (!bridge) return
  const mine = ++asked
  tell({ ...glass, on })
  if (!on && document.documentElement.dataset['glass'] === '') {
    document.documentElement.dataset['glass'] = 'leaving'
    await Promise.race([closed(), new Promise((done) => setTimeout(done, LEAVES_AT_MOST_MS))])
    if (mine !== asked) return
  }
  const now = await bridge.set(on)
  if (mine === asked) hear(now)
}

/** Before the page is drawn for the first time (main.tsx), after the themes. */
export function startGlass() {
  const bridge = window.yolren?.glass
  if (!isMainWindow() || !bridge) return
  const mine = asked
  const first = (now: WindowGlass) => {
    if (mine === asked) hear(now)
  }
  void bridge.state().then(first, () => first(NONE))
  bridge.onChange(hear)
  onThemes(() => {
    if (document.documentElement.dataset['glass'] === '') draw()
  })
}
