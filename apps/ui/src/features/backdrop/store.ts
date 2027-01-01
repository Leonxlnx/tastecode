/**
 * What is behind the app (Settings › Appearance › Background): the clouds that come with it, or a
 * picture of the person's own. What is set is kept in localStorage like the interface's other
 * settings, a picture of their own as one file by the desktop host. Only one of the two is shown;
 * the other, and both while the background is off, wait as they were. Outside React; the layer that
 * draws it is Backdrop.tsx.
 *
 * The page's colours over the picture are one style sheet with a part per look, worked out when
 * something about it changes and kept, so that public/theme-start.js can put it on the page before
 * anything is drawn. With no picture there is no sheet, no layer, and nothing here runs.
 */
import { useSyncExternalStore } from 'react'
import { hex, parseColour } from '@harness/themes'
import { host } from '../../host'
import { isMainWindow } from '../../windowKind'
import { onLook, shownLook, type Look } from '../../theme'
import { useShownLook } from '../themes'
import { onThemes, themeColours } from '../themes/store'
import { CLOUDS, cloudsAt, cloudsWith } from './clouds'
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

/** What one picture is like. */
export interface Drawn {
  /** Measured as it is drawn, so with its blur: a blurred picture has no glaring places left. */
  tone: Tone
  /** The same of the picture itself. */
  sharp: Tone
  small: string
}

export interface Backdrop extends BackdropSettings, Drawn {
  /** Tells one picture from the next. */
  id: string
  size: Size
  /** The light look has a picture of its own; what stands above is the dark one's then. */
  light?: Drawn
  /** Whether the copy that is drawn has this blur: not while the slider is moved. */
  made: boolean
  soft: boolean
}

export type Kind = 'clouds' | 'own'
export const kindOf = (of: Pick<Backdrop, 'id'>): Kind => (of.id === CLOUDS ? 'clouds' : 'own')

/** The dark clouds are open where the page's words stand, as long as nobody brings the light up there. */
const LOW = 0.6
/** The background as one look has it. */
export function inLook(of: Backdrop, look: Look): Backdrop {
  const one = look === 'light' && of.light ? { ...of, ...of.light } : of
  if (one.tone.open === undefined || one.focus.y <= LOW) return one
  const { open: _, ...tone } = one.tone
  return { ...one, tone }
}

export const FIRST: BackdropSettings = {
  where: 'start',
  dim: 0,
  blur: 0,
  focus: { x: 0.5, y: 0.5 },
}

const KEY = 'yolren.picture'
/** What is not shown just now, and which of them comes back when the background is switched on. */
const REST_KEY = 'yolren.picture.rest'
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

/** What somebody set about one, as far as it can be read. */
function settingsIn(o: Record<string, unknown>): BackdropSettings {
  const focus = record(o['focus'])
  return {
    where: o['where'] === 'app' ? 'app' : 'start',
    dim: Math.round(number(o['dim'], 0, 100, FIRST.dim)),
    blur: Math.round(number(o['blur'], 0, 100, FIRST.blur)),
    focus: { x: number(focus['x'], 0, 1, 0.5), y: number(focus['y'], 0, 1, 0.5) },
  }
}

/** Whatever was kept, as a background there is; undefined for none. */
export function backdropIn(kept: unknown): Backdrop | undefined {
  const o = record(kept)
  const size = record(o['size'])
  const { id, small } = o
  if (id === CLOUDS) {
    // The app knows its own pictures; only how a blurred one was measured is worth keeping.
    const clouds = cloudsWith(settingsIn(o))
    if (!clouds.blur) return clouds
    const light = record(o['light'])['tone']
    if (o['made'] === false || !o['tone'] || !light) return { ...clouds, made: false }
    return withTones(clouds, { dark: toneIn(o['tone']), light: toneIn(light) })
  }
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return undefined
  const [width, height] = [
    number(size['width'], 1, 20_000, 0),
    number(size['height'], 1, 20_000, 0),
  ]
  if (!width || !height) return undefined
  return {
    id,
    ...settingsIn(o),
    size: { width, height },
    tone: toneIn(o['tone']),
    sharp: toneIn(o['sharp']),
    made: o['made'] !== false,
    small:
      typeof small === 'string' && /^data:image\/[a-z]+;base64,[\w+/=]+$/.test(small) ? small : '',
    soft: o['soft'] === true,
  }
}

/** The same background measured anew, in one look or both. What its words stand on stays as it was. */
function withTones(of: Backdrop, tones: Partial<Record<Look, Tone>>): Backdrop {
  const { open } = of.sharp
  const dark = tones.dark && (open === undefined ? tones.dark : { ...tones.dark, open })
  return {
    ...of,
    ...(dark && { tone: dark }),
    ...(of.light && tones.light && { light: { ...of.light, tone: tones.light } }),
  }
}

/** Without its blur yet it is covered as the sharp picture has to be. */
const covered = (of: Backdrop): Backdrop =>
  of.made ? of : withTones(of, { dark: of.sharp, ...(of.light && { light: of.light.sharp }) })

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
  /** There is a picture of the person's own, shown or not. */
  hasOwn: boolean
}

let backdrop: Backdrop | undefined
/** What waits: the one that is not shown, or both while the background is off. */
let rest: Partial<Record<Kind, Backdrop>> & { last?: Kind } = {}
let lost = false

/** What is drawn for one look, and the same in small, for Settings' little windows. `fine`: how much
    blur it has, once it is as sharp as it will be. */
type Picture = { url: string; preview: string; fine?: number }
/** The pictures in use, each kind's by look. Of the clouds only the blurred: the others are files. */
const drawn: Record<Kind, Partial<Record<Look, Picture>>> = { clouds: {}, own: {} }

function pictureOf(look: Look): Partial<Picture> {
  if (!backdrop || lost) return {}
  const kind = kindOf(backdrop)
  const made = drawn[kind][look]
  if (made || kind === 'own') return made ?? {}
  // Until the blurred one is made, its placeholder stands there, which is as soft.
  const url = backdrop.blur ? inLook(backdrop, look).small : cloudsAt(look)
  return { url, preview: url }
}

let views: Partial<Record<Look, BackdropView>> = {}
const listeners = new Set<() => void>()
function tell() {
  views = {}
  for (const listener of listeners) listener()
}
/** The background as a look has it: the one on the page, unless told which. */
export const backdropView = (look = shownLook()): BackdropView =>
  (views[look] ??= {
    backdrop: backdrop && inLook(backdrop, look),
    url: undefined,
    preview: undefined,
    ...pictureOf(look),
    lost,
    hasOwn: !!rest.own || (!!backdrop && kindOf(backdrop) === 'own'),
  })
export const onBackdrop = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export function useBackdrop(look?: Look) {
  const now = useShownLook()
  const of = look ?? now
  return useSyncExternalStore(onBackdrop, () => backdropView(of))
}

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

export const css = ([r, g, b]: Rgb, share?: number) =>
  `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)}${share === undefined ? '' : ` / ${share}`})`

/** One look's colours as custom properties, for the page and for a small window of Settings. */
export function veilTokens(
  look: Look,
  of: Pick<Backdrop, 'tone' | 'dim'>,
  paper: Paper = paperOf(look),
): Record<string, string> {
  const veil = veilOf(look, of.tone, paper, of.dim)
  const flat = laid(paper.ground, veil.ground, of.tone.mean)
  return {
    '--bd-ground': css(paper.ground, veil.ground),
    '--bd-under': css(paper.ground),
    '--bd-rail': css(paper.ground, veil.rail),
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
  const part = (look: Look) => {
    const one = inLook(of, look)
    const tokens = {
      '--bd-small': one.small ? `url(${one.small})` : 'none',
      ...veilTokens(look, one),
    }
    return `:root[data-theme='${look}'] {\n${Object.entries(tokens)
      .map(([token, value]) => `  ${token}: ${value};\n`)
      .join('')}}\n`
  }
  return LOOKS.map(part).join('')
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
      const { tone, dim } = inLook(backdrop, look)
      const share = veilOf(look, tone, paperOf(look), dim).ground
      const [r, g, b] = laid(ground, share, tone.mean)
      grounds[look] = hex({ r: r / 255, g: g / 255, b: b / 255, a: 1 })
    } else if (themed) grounds[look] = hex({ ...parseColour(themed)!, a: 1 })
  }
  window.yolren?.grounds?.(grounds)
}

// ── the picture ──

/** Where the shell hands out what is kept. A plain browser has no shell and keeps nothing. */
const addressOf = (of: Backdrop) =>
  window.yolren ? `tastecode-attachment://background/${of.id}-${of.blur}` : undefined

/** Draws `next` as a kind's picture in some looks. Object URLs nothing draws any more are let go. */
function use(kind: Kind, looks: readonly Look[], next: Picture | undefined) {
  const urls = ({ url, preview }: Picture) => [url, preview]
  const before = looks.flatMap((look) => (drawn[kind][look] ? urls(drawn[kind][look]) : []))
  for (const look of looks) {
    if (next) drawn[kind][look] = next
    else delete drawn[kind][look]
  }
  const used = new Set(LOOKS.flatMap((look) => (drawn[kind][look] ? urls(drawn[kind][look]) : [])))
  const gone = new Set(before.filter((one) => one.startsWith('blob:') && !used.has(one)))
  // The one before is still under the new one as that fades in.
  if (gone.size) setTimeout(() => gone.forEach((one) => URL.revokeObjectURL(one)), 4_000)
}
/** One picture of the person's own, in both looks. */
const useOwn = (next: Picture | undefined) => use('own', LOOKS, next)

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

/** The clouds, opened for a blur. */
let clouds: Partial<Record<Look, Promise<ImageBitmap>>> = {}
async function openClouds(look: Look) {
  const file = new Image()
  file.src = cloudsAt(look)
  await file.decode()
  return createImageBitmap(file)
}

function openedOf(of: Backdrop, look: Look) {
  if (kindOf(of) === 'clouds') return (clouds[look] ??= openClouds(look))
  const held = originalOf(of)
  return (held.bitmap ??= held.blob.then((blob) => createImageBitmap(blob)))
}

function letGo() {
  const held = original
  // A plain browser has no shell to ask for it again.
  original = held && !host.available ? { id: held.id, blob: held.blob } : undefined
  for (const opened of [held?.bitmap, ...Object.values(clouds)])
    void opened?.then(
      (bitmap) => bitmap.close(),
      () => {},
    )
  clouds = {}
}

/** Settings shows the background: the picture stays opened for the slider until the answer is called. */
let editing = false
export function editBackdrop(): () => void {
  editing = true
  // Settings shows the clouds of both looks.
  if (backdrop) makeMissing()
  return () => {
    editing = false
    rested()
  }
}
/** Nobody moves the blur and none is being made any more: the opened picture goes. */
function rested() {
  if (!editing && !making && !wanted && !resting) letGo()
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
let resting = 0

async function make(of: Backdrop, blur: number, fine: boolean, look: Look) {
  if (blur === 0) return { blob: await originalOf(of).blob, tone: of.sharp }
  const { width, height } = drawnOn(stageOf(windowSize(), screenSize()), of.size)
  // A little blur on a wide picture: as many pixels as are still told apart, or it would jump from
  // sharp to soft with the first step of the slider.
  const told = (Math.max(width, height) * devicePixelRatio) / Math.max(1, blurPx(blur) * 0.75)
  const edge = fine ? Math.min(KEPT_EDGE, Math.max(FINE_EDGE, told)) : LIVE_EDGE
  return blurred(await openedOf(of, look), blur, width, Math.round(edge))
}

/** A picture of their own once for both looks. Of the clouds the ones somebody sees: both in
    Settings, else the page's. */
const looksOf = (kind: Kind): readonly Look[] =>
  kind === 'own' ? ['dark'] : editing ? LOOKS : [shownLook()]

/** Draws the last blur asked for; one at a time, and what came meanwhile is left out. */
async function run() {
  if (making) return
  making = true
  try {
    while (wanted && backdrop) {
      const { blur, fine } = wanted
      wanted = undefined
      const of = backdrop
      const kind = kindOf(of)
      let blob: Blob | undefined
      const looks = looksOf(kind)
      for (const look of looks) {
        if (fine && blur && drawn[kind][look]?.fine === blur) continue
        // The clouds as they are: nothing to make, their files are drawn again.
        const made = kind === 'clouds' && !blur ? undefined : await make(of, blur, fine, look)
        if (backdrop?.id !== of.id) break
        const url = made && URL.createObjectURL(made.blob)
        backdrop = withTones(backdrop, { [look]: made?.tone ?? inLook(of, look).sharp })
        use(
          kind,
          kind === 'own' ? LOOKS : [look],
          url ? { url, preview: url, ...(fine && { fine: blur }) } : undefined,
        )
        blob = made?.blob
      }
      if (backdrop?.id !== of.id) continue
      // The other look's clouds had another blur: made when they are seen.
      if (kind === 'clouds' && looks.length === 1)
        use(kind, [looks[0] === 'dark' ? 'light' : 'dark'], undefined)
      draw()
      reportGrounds()
      tell()
      if (!fine) continue
      if (kind === 'own' && blob) {
        const shown = blur === 0 ? null : await dataUrlOf(blob)
        if (backdrop?.id !== of.id) continue
        if (host.available) host.send({ type: 'background.shown', shown })
      }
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
  clearTimeout(resting)
  resting = 0
}

function askBlur(blur: number) {
  noBlur()
  wanted = { blur, fine: false }
  resting = window.setTimeout(() => {
    resting = 0
    wanted = { blur, fine: true }
    void run()
  }, REST_MS)
  void run()
}

/**
 * Makes the blurred picture where there is none yet: one of their own whose slider was being moved as
 * the app closed, and the clouds, whose blurred copies nobody keeps.
 */
function makeMissing() {
  if (!backdrop?.blur || lost || wanted || resting) return
  const kind = kindOf(backdrop)
  if (kind === 'own' ? backdrop.made : looksOf(kind).every((look) => drawn[kind][look])) return
  wanted = { blur: backdrop.blur, fine: true }
  void run()
}

function keep() {
  write(KEY, backdrop ? JSON.stringify(backdrop) : null)
  write(REST_KEY, rest.own || rest.clouds ? JSON.stringify(rest) : null)
}

/** Everything that follows a change of what is shown. */
function changed() {
  keep()
  draw()
  reportGrounds()
  tell()
}

/** Changes something about the background; shown at once and kept. */
export function setBackdrop(patch: Partial<BackdropSettings>) {
  if (!backdrop) return
  const before = backdrop
  backdrop = { ...before, ...settingsIn({ ...before, ...patch }) }
  const blurs = backdrop.blur !== before.blur
  if (blurs) backdrop.made = false
  keep()
  draw()
  if (blurs) askBlur(backdrop.blur)
  else reportGrounds()
  tell()
}

/** What is shown steps aside as it is. */
function setAside() {
  noBlur()
  letGo()
  if (backdrop) rest[kindOf(backdrop)] = backdrop
  backdrop = undefined
}

/** Shows one, as it was the last time; the clouds with nothing set where there is none. */
function bring(kind: Kind) {
  const { where } = backdrop ?? rest[rest.last ?? kind] ?? FIRST
  setAside()
  const next = kind === 'own' ? rest.own : (rest.clouds ?? cloudsWith(FIRST))
  delete rest[kind]
  delete rest.last
  lost = false
  if (next) {
    // Where it shows is asked once, whichever picture it is.
    backdrop = covered({ ...next, where })
    if (kind === 'own' && !drawn.own.dark) {
      const address = addressOf(next)
      useOwn(address ? { url: address, preview: address } : undefined)
    }
  }
  changed()
  makeMissing()
}

/** On: what was there the last time, the clouds the first time. Off: the plain page. */
export function switchBackdrop(on: boolean) {
  if (on === !!backdrop) return
  if (on) return bring(rest.last && rest[rest.last] ? rest.last : 'clouds')
  const last = kindOf(backdrop!)
  setAside()
  rest.last = last
  lost = false
  changed()
}

/** The clouds, or the person's own picture where there is one. */
export function showKind(kind: Kind) {
  if (backdrop && kindOf(backdrop) === kind) return
  if (kind === 'clouds' || rest.own) bring(kind)
}

/** Takes a file somebody dropped, pasted or chose. Throws a PictureError with what to tell them. */
export async function takePicture(file: File, still = () => true): Promise<void> {
  const ready = await preparePicture(file)
  // Another one was handed over meanwhile, or none is wanted any more.
  if (still()) putPicture(ready)
}

export function putPicture(ready: Ready) {
  // Another picture keeps where it is shown and how strong; its middle is a new question.
  const { where } = backdrop ?? rest[rest.last ?? 'own'] ?? FIRST
  const before = backdrop && kindOf(backdrop) === 'own' ? backdrop : rest.own
  setAside()
  delete rest.own
  delete rest.last
  backdrop = {
    id: crypto.randomUUID(),
    where,
    dim: before?.dim ?? FIRST.dim,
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
  useOwn({ url: URL.createObjectURL(ready.blob), preview: URL.createObjectURL(ready.preview) })
  if (host.available) host.send({ type: 'background.save', picture: ready.dataUrl })
  changed()
}

/** The person's own picture is gone for good; behind the app are the clouds then. */
export function removeOwn() {
  const shown = !!backdrop && kindOf(backdrop) === 'own'
  if (shown) setAside()
  const where = rest.own?.where
  forgetOwn()
  if (!shown) return changed()
  rest.clouds = { ...(rest.clouds ?? cloudsWith(FIRST)), where: where ?? FIRST.where }
  rest.last = 'clouds'
  bring('clouds')
}
function forgetOwn() {
  if (!rest.own) return
  delete rest.own
  original = undefined
  useOwn(undefined)
  if (host.available) host.send({ type: 'background.save', picture: null })
}

/** Nothing behind the app and nothing kept of it: as it came. */
export function removeBackdrop() {
  setAside()
  forgetOwn()
  use('clouds', LOOKS, undefined)
  rest = {}
  lost = false
  changed()
}

/**
 * Removes it as `removeBackdrop` does and answers how to put it back as it was. A picture of their
 * own is asked for first: once it is removed nobody has it any more.
 */
export async function takeOut(): Promise<(() => void) | undefined> {
  const own = backdrop && kindOf(backdrop) === 'own' ? backdrop : rest.own
  if (!backdrop && !own) return undefined
  const was = { backdrop, rest: { ...rest } }
  const blob = own && (await originalOf(own).blob.catch(() => undefined))
  removeBackdrop()
  return () => {
    void (async () => {
      const picture = blob && (await dataUrlOf(blob))
      if (backdrop) return
      // The copy for drawing went with the picture it was made from.
      const back = (one: Backdrop | undefined) =>
        one && kindOf(one) === 'own' ? blob && { ...one, made: one.blur === 0 } : one
      const mine = back(was.rest.own)
      rest = { ...was.rest }
      if (mine) rest.own = mine
      else delete rest.own
      backdrop = back(was.backdrop)
      if (own && blob) {
        original = { id: own.id, blob: Promise.resolve(blob) }
        const url = URL.createObjectURL(blob)
        useOwn({ url, preview: url })
        if (host.available) host.send({ type: 'background.save', picture: picture! })
      }
      changed()
      makeMissing()
    })()
  }
}

/** The file the shell handed out was none: the plain page, and Settings says why. */
export function pictureFailed(of: string) {
  if (!backdrop || lost || of.startsWith('blob:')) return
  if (of !== backdropView().url || kindOf(backdrop) !== 'own') return
  lost = true
  useOwn(undefined)
  draw()
  tell()
}

/** Before the page is drawn for the first time (main.tsx), after the themes. */
export function startBackdrop() {
  if (!isMainWindow()) return
  const kept = (key: string): unknown => {
    try {
      return JSON.parse(read(key) ?? 'null')
    } catch {
      return null
    }
  }
  backdrop = backdropIn(kept(KEY))
  const waits = record(kept(REST_KEY))
  const own = backdropIn(waits['own'])
  const waiting = backdropIn(waits['clouds'])
  rest = {
    // Nothing kept it: a plain browser starts without.
    ...(own && kindOf(own) === 'own' && addressOf(own) ? { own } : {}),
    ...(waiting && kindOf(waiting) === 'clouds' ? { clouds: waiting } : {}),
    ...(waits['last'] === 'own' || waits['last'] === 'clouds' ? { last: waits['last'] } : {}),
  }
  // Closed while the blur was being moved: what is kept has another one, or none yet. It is covered
  // as the picture itself has to be until the blur is made.
  backdrop &&= covered(backdrop)
  if (backdrop && kindOf(backdrop) === 'own') {
    const address = addressOf(backdrop)
    if (address) useOwn({ url: address, preview: address })
    else {
      backdrop = undefined
      keep()
    }
  }
  draw()
  if (backdrop) {
    // The themes have told the shell theirs just now.
    reportGrounds()
    makeMissing()
  }
  // The other look has clouds of its own.
  onLook(() => makeMissing())
  // Another theme's colours: how much of them it takes is worked out anew.
  onThemes(() => {
    if (!backdrop) return
    draw()
    reportGrounds()
  })
}
