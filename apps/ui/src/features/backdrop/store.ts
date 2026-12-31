/**
 * The person's own background picture (Settings › Appearance › Background): what is set, kept in
 * localStorage like the interface's other settings, and the picture itself, kept as one file by the
 * desktop host. Outside React; the layer that draws it is Backdrop.tsx.
 *
 * The page's colours over the picture are one style sheet with a part per look, worked out when
 * something about it changes and kept, so that public/theme-start.js can put it on the page before
 * anything is drawn. With no picture there is no sheet, no layer, and nothing here runs.
 */
import { useSyncExternalStore } from 'react'
import { hex, parseColour } from '@harness/themes'
import { host } from '../../host'
import { isMainWindow } from '../../windowKind'
import type { Look } from '../../theme'
import { onThemes, themeColours } from '../themes/store'
import {
  blobOf,
  blurPx,
  blurred,
  dataUrlOf,
  KEPT_EDGE,
  PictureError,
  preparePicture,
  type Ready,
} from './picture'
import { drawnOn, stageOf, type Point, type Size } from './place'
import { laid, veilOf, type Paper, type Rgb, type Tone } from './veil'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** Behind the New chat page alone, or behind all of the app. */
export type Where = 'start' | 'app'

/** What the person sets about it. */
export interface BackdropSettings {
  where: Where
  /** 0 the least that keeps every word readable, 100 nearly the plain page. */
  dim: number
  blur: number
  /** What stays in view: 0-1 across and down the picture. */
  focus: Point
}

export interface Backdrop extends BackdropSettings {
  /** Tells one picture from the next. */
  id: string
  size: Size
  /** Measured as it is drawn, so with its blur: a blurred picture has no glaring places left. */
  tone: Tone
  /** The same of the picture itself. */
  sharp: Tone
  /** Whether the copy the shell keeps for drawing has this blur: not while the slider is moved. */
  made: boolean
  small: string
  soft: boolean
}

export const FIRST: BackdropSettings = {
  where: 'start',
  dim: 0,
  blur: 0,
  focus: { x: 0.5, y: 0.5 },
}

const KEY = 'yolren.picture'
const SHEET_KEY = 'yolren.picture.sheet'
const SHEET_ID = 'yl-picture'
const LOOKS = ['dark', 'light'] as const satisfies readonly Look[]

const number = (value: unknown, low: number, high: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(high, Math.max(low, value))
    : fallback
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

/** Not measured is as if anything could be in it. */
function toneIn(kept: unknown): Tone {
  const o = record(kept)
  const mean = Array.isArray(o['mean']) ? o['mean'] : []
  const part = (c: number) => number(mean[c], 0, 255, 128)
  return {
    bright: number(o['bright'], 0, 255, 255),
    dark: number(o['dark'], 0, 255, 0),
    busy: number(o['busy'], 0, 1, 0),
    mean: [part(0), part(1), part(2)],
  }
}

/** Whatever was kept, as a background there is; undefined for none. */
export function backdropIn(kept: unknown): Backdrop | undefined {
  const o = record(kept)
  const size = record(o['size'])
  const focus = record(o['focus'])
  const { id, small } = o
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return undefined
  const [width, height] = [
    number(size['width'], 1, 20_000, 0),
    number(size['height'], 1, 20_000, 0),
  ]
  if (!width || !height) return undefined
  return {
    id,
    where: o['where'] === 'app' ? 'app' : 'start',
    dim: Math.round(number(o['dim'], 0, 100, FIRST.dim)),
    blur: Math.round(number(o['blur'], 0, 100, FIRST.blur)),
    focus: { x: number(focus['x'], 0, 1, 0.5), y: number(focus['y'], 0, 1, 0.5) },
    size: { width, height },
    tone: toneIn(o['tone']),
    sharp: toneIn(o['sharp']),
    made: o['made'] !== false,
    small:
      typeof small === 'string' && /^data:image\/[a-z]+;base64,[\w+/=]+$/.test(small) ? small : '',
    soft: o['soft'] === true,
  }
}

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key)
    else if (localStorage.getItem(key) !== value) localStorage.setItem(key, value)
  } catch {
    // Full or not there: it holds for this window.
  }
}

/** Everything a page reads, as one value that is replaced whole on every change. */
export interface BackdropView {
  backdrop: Backdrop | undefined
  /** What the window draws, once there is something to draw. */
  url: string | undefined
  /** The same in small, for Settings' little windows. */
  preview: string | undefined
  /** The kept file is gone from the app's folder. */
  lost: boolean
}

let backdrop: Backdrop | undefined
let url: string | undefined
let preview: string | undefined
let lost = false
let view: BackdropView | undefined
const listeners = new Set<() => void>()
function tell() {
  view = undefined
  for (const listener of listeners) listener()
}
export const backdropView = (): BackdropView => (view ??= { backdrop, url, preview, lost })
export const onBackdrop = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const useBackdrop = () => useSyncExternalStore(onBackdrop, backdropView)

// ── the page's colours over it ──

/** The app's own looks as the stylesheets have them; a theme names its colours itself. */
const OWN: Record<Look, Paper> = {
  dark: { ground: [9, 9, 9], page: [19, 19, 19], text: [230, 230, 231], soft: [162, 162, 166] },
  light: {
    ground: [243, 244, 246],
    page: [255, 255, 255],
    text: [31, 31, 34],
    soft: [92, 92, 99],
  },
}

const rgbOf = (colour: string): Rgb => {
  const { r, g, b } = parseColour(colour)!
  return [r * 255, g * 255, b * 255]
}
export function paperOf(look: Look, colours = themeColours(look)): Paper {
  if (!colours) return OWN[look]
  return {
    ground: rgbOf(colours.sidebar),
    page: rgbOf(colours.base),
    text: rgbOf(colours.text),
    soft: rgbOf(colours['text-soft']),
  }
}

const css = ([r, g, b]: Rgb, share?: number) =>
  `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)}${share === undefined ? '' : ` / ${share}`})`

/** One look's colours as custom properties, for the page and for a small window of Settings. */
export function veilTokens(
  look: Look,
  of: Pick<Backdrop, 'tone' | 'dim'>,
  paper = paperOf(look),
): Record<string, string> {
  const veil = veilOf(look, of.tone, paper, of.dim)
  const flat = laid(paper.ground, veil.ground, of.tone.mean)
  return {
    '--bd-ground': css(paper.ground, veil.ground),
    '--bd-under': css(paper.ground),
    '--bd-home': css(paper.page, veil.home),
    '--bd-chat': css(paper.page, veil.chat),
    '--bd-home-share': `${veil.home}`,
    '--bd-chat-share': `${veil.chat}`,
    '--bd-soft': css(veil.soft),
    '--bd-faint': css(veil.faint),
    '--bd-flat': css(flat),
    '--bd-flat-chat': css(laid(paper.page, veil.chat, flat)),
  }
}

/** The sheet that lets the picture be seen through the page (styles/features/backdrop.css). */
export function sheetOf(of: Backdrop): string {
  const part = (look: Look) =>
    `:root[data-theme='${look}'] {\n${Object.entries(veilTokens(look, of))
      .map(([token, value]) => `  ${token}: ${value};\n`)
      .join('')}}\n`
  return `:root { --bd-small: ${of.small ? `url(${of.small})` : 'none'}; }\n${LOOKS.map(part).join('')}`
}

function draw() {
  const root = document.documentElement
  const shown = backdrop && !lost ? backdrop : undefined
  const sheet = document.getElementById(SHEET_ID)
  if (!shown) {
    sheet?.remove()
    delete root.dataset['backdrop']
    write(SHEET_KEY, null)
    return
  }
  const text = sheetOf(shown)
  if (sheet) {
    if (sheet.textContent !== text) sheet.textContent = text
  } else {
    const made = document.createElement('style')
    made.id = SHEET_ID
    made.textContent = text
    document.head.append(made)
  }
  root.dataset['backdrop'] = shown.where
  write(SHEET_KEY, text)
}

/**
 * Tells the shell the colour each look's window has where its page has not drawn yet: the edge of a
 * window that is being pulled larger, and a start. With the picture behind everything that is the
 * picture's own colour from far away, else the theme's ground as always.
 */
function reportGrounds() {
  const grounds: Partial<Record<Look, string>> = {}
  for (const look of LOOKS) {
    const themed = themeColours(look)?.sidebar
    if (backdrop && !lost && backdrop.where === 'app') {
      const { ground } = paperOf(look)
      const share = veilOf(look, backdrop.tone, paperOf(look), backdrop.dim).ground
      const [r, g, b] = laid(ground, share, backdrop.tone.mean)
      grounds[look] = hex({ r: r / 255, g: g / 255, b: b / 255, a: 1 })
    } else if (themed) grounds[look] = hex({ ...parseColour(themed)!, a: 1 })
  }
  window.yolren?.grounds?.(grounds)
}

// ── the picture ──

/** Where the shell hands out what is kept. A plain browser has no shell and keeps nothing. */
const addressOf = (of: Backdrop) =>
  window.yolren ? `tastecode-attachment://background/${of.id}-${of.blur}` : undefined

/** Object URLs in use; what they stood for is let go once nothing draws it any more. */
let mine: string[] = []
function use(next: string | undefined, small: string | undefined) {
  const before = mine
  mine = [next, small].filter((one) => one?.startsWith('blob:')) as string[]
  url = next
  preview = small
  const gone = before.filter((one) => !mine.includes(one))
  // The one before is still under the new one as that fades in.
  if (gone.length) setTimeout(() => gone.forEach((one) => URL.revokeObjectURL(one)), 4_000)
}

/** The kept picture, for another blur; asked for once and held only while somebody may move it. */
let original: { id: string; blob: Promise<Blob>; bitmap?: Promise<ImageBitmap> } | undefined

function keptBlob(): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (!host.available) return reject(new PictureError('The picture is gone. Choose it again.'))
    const stop = host.on((message) => {
      if (message.type !== 'background.state') return
      stop()
      if (message.picture) resolve(blobOf(message.picture))
      else reject(new PictureError('The picture is gone. Choose it again.'))
    })
    host.send({ type: 'background.watch' })
  })
}

function originalOf(of: Backdrop) {
  if (original?.id !== of.id) original = { id: of.id, blob: keptBlob() }
  return original
}

function openedOf(of: Backdrop) {
  const held = originalOf(of)
  return (held.bitmap ??= held.blob.then((blob) => createImageBitmap(blob)))
}

function letGo() {
  const held = original
  // A plain browser has no shell to ask for it again.
  original = held && !host.available ? { id: held.id, blob: held.blob } : undefined
  void held?.bitmap?.then(
    (bitmap) => bitmap.close(),
    () => {},
  )
}

/** Settings shows the background: the picture stays opened for the slider until the answer is called. */
let editing = false
export function editBackdrop(): () => void {
  editing = true
  return () => {
    editing = false
    rested()
  }
}
/** Nobody moves the blur and none is being made any more: the opened picture goes. */
function rested() {
  if (!editing && !making && !wanted && !rest) letGo()
}

const windowSize = (): Size => ({ width: innerWidth, height: innerHeight })
/** The screen in the page's own pixels: a zoomed page has fewer. */
export const screenSize = (): Size => {
  const zoom = window.yolren?.zoom.get() || 1
  return { width: screen.width / zoom, height: screen.height / zoom }
}

/** While a slider is moved; the last one is made sharp and kept. */
const LIVE_EDGE = 800
const FINE_EDGE = 1920
const REST_MS = 260
let making = false
let wanted: { blur: number; fine: boolean } | undefined
let rest = 0

async function make(of: Backdrop, blur: number, fine: boolean) {
  if (blur === 0) return { blob: await originalOf(of).blob, tone: of.sharp }
  const { width, height } = drawnOn(stageOf(windowSize(), screenSize()), of.size)
  // A little blur on a wide picture: as many pixels as are still told apart, or it would jump from
  // sharp to soft with the first step of the slider.
  const told = (Math.max(width, height) * devicePixelRatio) / Math.max(1, blurPx(blur) * 0.75)
  const edge = fine ? Math.min(KEPT_EDGE, Math.max(FINE_EDGE, told)) : LIVE_EDGE
  return blurred(await openedOf(of), blur, width, Math.round(edge))
}

/** Draws the last blur asked for; one at a time, and what came meanwhile is left out. */
async function run() {
  if (making) return
  making = true
  try {
    while (wanted && backdrop) {
      const { blur, fine } = wanted
      wanted = undefined
      const of = backdrop
      const made = await make(of, blur, fine)
      if (backdrop?.id !== of.id) continue
      const next = URL.createObjectURL(made.blob)
      backdrop = { ...backdrop, tone: made.tone }
      use(next, next)
      draw()
      reportGrounds()
      tell()
      if (!fine) continue
      const shown = blur === 0 ? null : await dataUrlOf(made.blob)
      if (backdrop?.id !== of.id) continue
      if (host.available) host.send({ type: 'background.shown', shown })
      if (backdrop.blur !== blur) continue
      backdrop = { ...backdrop, made: true }
      keep()
    }
  } catch {
    // The kept file is gone or broken: what is on the page stays, and the next start says so.
    wanted = undefined
  } finally {
    making = false
    rested()
  }
}

function noBlur() {
  wanted = undefined
  clearTimeout(rest)
  rest = 0
}

function askBlur(blur: number) {
  noBlur()
  wanted = { blur, fine: false }
  rest = window.setTimeout(() => {
    rest = 0
    wanted = { blur, fine: true }
    void run()
  }, REST_MS)
  void run()
}

const keep = () => write(KEY, backdrop ? JSON.stringify(backdrop) : null)

/** Changes something about the background; shown at once and kept. */
export function setBackdrop(patch: Partial<BackdropSettings>) {
  if (!backdrop) return
  const before = backdrop
  backdrop = backdropIn({ ...before, ...patch })!
  const blurs = backdrop.blur !== before.blur
  if (blurs) backdrop.made = false
  keep()
  draw()
  if (blurs) askBlur(backdrop.blur)
  else reportGrounds()
  tell()
}

/** Takes a file somebody dropped, pasted or chose. Throws a PictureError with what to tell them. */
export async function takePicture(file: File, still = () => true): Promise<void> {
  const ready = await preparePicture(file)
  // Another one was handed over meanwhile, or none is wanted any more.
  if (still()) putPicture(ready)
}

export function putPicture(ready: Ready) {
  // Another picture keeps where it is shown and how strong; its middle is a new question.
  const { where, dim } = backdrop ?? FIRST
  letGo()
  noBlur()
  backdrop = {
    id: crypto.randomUUID(),
    where,
    dim,
    blur: FIRST.blur,
    focus: { ...FIRST.focus },
    size: ready.size,
    tone: ready.tone,
    sharp: ready.tone,
    made: true,
    small: ready.small,
    soft: ready.soft,
  }
  original = { id: backdrop.id, blob: Promise.resolve(ready.blob) }
  lost = false
  use(URL.createObjectURL(ready.blob), URL.createObjectURL(ready.preview))
  if (host.available) host.send({ type: 'background.save', picture: ready.dataUrl })
  keep()
  draw()
  reportGrounds()
  tell()
}

export function removeBackdrop() {
  if (!backdrop) return
  letGo()
  noBlur()
  backdrop = undefined
  lost = false
  use(undefined, undefined)
  if (host.available) host.send({ type: 'background.save', picture: null })
  keep()
  draw()
  reportGrounds()
  tell()
}

/**
 * Removes it as `removeBackdrop` does and answers how to put it back as it was. The picture is asked
 * for first: once it is removed nobody has it any more.
 */
export async function takeOut(): Promise<(() => void) | undefined> {
  if (!backdrop) return undefined
  const was = backdrop
  const small = preview
  const blob = await originalOf(was).blob.catch(() => undefined)
  removeBackdrop()
  if (!blob) return undefined
  return () => {
    void dataUrlOf(blob).then((picture) => {
      if (backdrop) return
      backdrop = { ...was, made: was.blur === 0 }
      lost = false
      original = { id: was.id, blob: Promise.resolve(blob) }
      use(URL.createObjectURL(blob), small?.startsWith('blob:') ? undefined : small)
      if (host.available) host.send({ type: 'background.save', picture })
      keep()
      draw()
      reportGrounds()
      tell()
      if (was.blur) askBlur(was.blur)
    })
  }
}

/** The file the shell handed out was none: the plain page, and Settings says why. */
export function pictureFailed(of: string) {
  if (of !== url || lost || of.startsWith('blob:')) return
  lost = true
  use(undefined, undefined)
  draw()
  tell()
}

/** Before the page is drawn for the first time (main.tsx), after the themes. */
export function startBackdrop() {
  if (!isMainWindow()) return
  try {
    backdrop = backdropIn(JSON.parse(read(KEY) ?? 'null'))
  } catch {
    backdrop = undefined
  }
  // Closed while the blur was being moved: what is kept has another one, or none yet. It is covered
  // as the picture itself has to be until the blur is made.
  const unmade = !!backdrop && !backdrop.made
  if (backdrop && unmade) backdrop = { ...backdrop, tone: backdrop.sharp }
  const address = backdrop && addressOf(backdrop)
  if (backdrop && !address) {
    // Nothing kept it: a plain browser starts without.
    backdrop = undefined
    keep()
  }
  use(address, address)
  draw()
  if (backdrop) {
    // The themes have told the shell theirs just now.
    reportGrounds()
    if (unmade) askBlur(backdrop.blur)
  }
  // Another theme's colours: how much of them it takes is worked out anew.
  onThemes(() => {
    if (!backdrop) return
    draw()
    reportGrounds()
  })
}
