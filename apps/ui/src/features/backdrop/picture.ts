/**
 * A picture of the user's as the New chat page's background, in place of the animation
 * (Settings › Appearance › Picture).
 *
 * The window never reads the file system: the user hands it a file (the file picker), it is
 * checked, decoded and scaled down once on a canvas to what a screen needs (which also drops its
 * EXIF data, GPS position included), and the desktop host copies the result into the app's own
 * data folder (`background.*` messages, host/background.ts) and hands it to every window. So the
 * original can move or go, a 40 MB photo costs a screen's worth of pixels, and nothing leaves the
 * computer. Without a host (a plain browser) the picture lives as long as the page.
 *
 * The blur is baked into a smaller copy once, when the picture or the blur changes, so the page
 * paints a plain bitmap and no CSS filter is recomputed while an answer streams.
 *
 * Ported in its approach from the classic interface (apps/web/src/app-background-image.ts,
 * removed in 44f6cc2c3), which kept its picture in IndexedDB instead.
 */
import { useSyncExternalStore } from 'react'
import { BACKGROUND_PICTURE_MAX } from '@yolren/contracts'
import { host } from '../../host'

export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
/** The biggest file accepted. */
export const PICTURE_FILE_MAX = 50 * 1024 * 1024
/** Longest edge of the kept copy, in pixels. */
export const PICTURE_EDGE = 2560
/** Longest edge of a blurred copy: blur hides anything finer. */
export const BLURRED_EDGE = 1600
/** Blur 100 in the blurred copy's own pixels (about 38 px on a 2560 px wide window). */
const BLUR_MOST = 24

export class PictureError extends Error {}

/** Why a picked file cannot be the background, or undefined when it may be tried. */
export function pictureProblem(file: { type: string; size: number }): string | undefined {
  if (!(PICTURE_TYPES as readonly string[]).includes(file.type))
    return 'Choose a PNG, JPEG or WebP picture.'
  if (file.size === 0) return 'That file is empty.'
  if (file.size > PICTURE_FILE_MAX) return 'Choose a picture under 50 MB.'
  return undefined
}

/** Whether the first bytes are those of a PNG, JPEG or WebP picture (not just its name). */
export function looksLikePicture(head: Uint8Array): boolean {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to))
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => head[i] === byte)
  const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  const webp = ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
  return png || jpeg || webp
}

/** The size that fits inside a square of `edge`, never enlarged. */
export function fitWithin(width: number, height: number, edge: number) {
  const scale = Math.min(1, edge / Math.max(width, height, 1))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function decode(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob)
  } catch {
    throw new PictureError('That picture could not be opened.')
  }
}

/** `bitmap` drawn at most `edge` px long (blurred by `blur` px), as a WebP (PNG where WebP can't be made). */
async function draw(bitmap: ImageBitmap, edge: number, blur: number): Promise<Blob> {
  const size = fitWithin(bitmap.width, bitmap.height, edge)
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')
  if (!context) throw new PictureError('This window cannot draw pictures.')
  context.imageSmoothingQuality = 'high'
  if (blur > 0) {
    // A blur fades towards transparent at the canvas edge; drawing the picture a little larger
    // keeps real pixels under the whole frame.
    const bleed = blur * 2
    context.filter = `blur(${blur}px)`
    context.drawImage(bitmap, -bleed, -bleed, size.width + bleed * 2, size.height + bleed * 2)
  } else {
    context.drawImage(bitmap, 0, 0, size.width, size.height)
  }
  const webp = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })
  return webp.type === 'image/webp' ? webp : canvas.convertToBlob({ type: 'image/png' })
}

const dataUrlOf = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new PictureError('The picture could not be kept.'))
    reader.readAsDataURL(blob)
  })

/** The copy of a picked file the app keeps, as a data URL. Throws PictureError. */
export async function preparePicture(file: File): Promise<string> {
  const problem = pictureProblem(file)
  if (problem) throw new PictureError(problem)
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  if (!looksLikePicture(head)) throw new PictureError('That picture could not be opened.')
  const bitmap = await decode(file)
  try {
    const url = await dataUrlOf(await draw(bitmap, PICTURE_EDGE, 0))
    if (url.length > BACKGROUND_PICTURE_MAX) throw new PictureError('That picture is too big.')
    return url
  } finally {
    bitmap.close()
  }
}

// ── how it shows (kept per window like the backdrop's config) ──

export interface PictureLook {
  /** How strongly the picture shows through, 0–100 (0 draws nothing). */
  amount: number
  /** 0 sharp to 100 most blurred. */
  blur: number
}

export const DEFAULT_PICTURE_LOOK: PictureLook = { amount: 60, blur: 0 }

const step = (v: unknown, fallback: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.round(Math.min(100, Math.max(0, n)))
}

export function normalizePictureLook(input: unknown): PictureLook {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return {
    amount: step(o['amount'], DEFAULT_PICTURE_LOOK.amount),
    blur: step(o['blur'], DEFAULT_PICTURE_LOOK.blur),
  }
}

const LOOK_KEY = 'yolren.backdrop.picture'
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

let look: PictureLook | null = null

export function pictureLook(): PictureLook {
  if (look) return look
  try {
    look = normalizePictureLook(JSON.parse(localStorage.getItem(LOOK_KEY) ?? 'null'))
  } catch {
    look = DEFAULT_PICTURE_LOOK
  }
  return look
}

export function setPictureLook(patch: Partial<PictureLook>) {
  const next = normalizePictureLook({ ...pictureLook(), ...patch })
  if (next.amount === pictureLook().amount && next.blur === pictureLook().blur) return
  look = next
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(next))
  } catch {
    // Kept for this session only.
  }
  tell()
}

export const usePictureLook = () => useSyncExternalStore(subscribe, pictureLook)

if (typeof addEventListener === 'function')
  addEventListener('storage', (e) => {
    if (e.key !== LOOK_KEY) return
    look = null
    tell()
  })

// ── the kept picture (the host's) ──

export interface KeptPicture {
  /** Whether the host has answered yet: until then nothing is known, not "no picture". */
  known: boolean
  picture?: string
}

let kept: KeptPicture = { known: false }
let watching = false

function keep(picture: string | undefined) {
  if (kept.known && kept.picture === picture) return
  kept = picture ? { known: true, picture } : { known: true }
  tell()
}

/** Asks the host for the picture once, when something first wants it. */
function watch() {
  if (watching) return
  watching = true
  if (!host.available) {
    // Nothing to ask: what this page kept is all there is.
    if (!kept.known) keep(undefined)
    return
  }
  host.on((message) => {
    if (message.type === 'background.state') keep(message.picture)
  })
  host.send({ type: 'background.watch' })
}

/** The kept picture as last heard. */
export const keptPicture = () => kept

/** Calls `listener` on every change (asking the host first, once); returns the way to stop. */
export function onKeptPicture(listener: () => void) {
  watch()
  return subscribe(listener)
}

export const useKeptPicture = () => useSyncExternalStore(onKeptPicture, keptPicture)
/** Whether there is one to show, or may be: not only chosen in Settings and never picked, and not
    turned all the way down. */
export const usePictured = () => {
  const { known, picture } = useKeptPicture()
  const { amount } = usePictureLook()
  return amount > 0 && (!known || picture !== undefined)
}

/** Keeps `picture` (a data URL from `preparePicture`), or removes the kept one for null. */
export function savePicture(picture: string | null) {
  keep(picture ?? undefined)
  if (host.available) host.send({ type: 'background.save', picture })
}

// ── the copy the page draws ──

function blobOf(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  const type = dataUrl.slice(5, dataUrl.indexOf(';'))
  const text = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return new Blob([bytes], { type })
}

/** px of blur in the blurred copy for a blur setting. */
export const blurPx = (blur: number) => Math.round((blur / 100) * BLUR_MOST * 10) / 10

let shown: { picture: string; blur: number; url: Promise<string> } | null = null

/**
 * An object URL of what the page draws for `picture` at `blur`: the kept copy itself, or a
 * blurred copy made once. One at a time; the one before is let go.
 */
export function displayUrl(picture: string, blur: number): Promise<string> {
  if (shown && shown.picture === picture && shown.blur === blur) return shown.url
  const before = shown
  const url = (async () => {
    const original = blobOf(picture)
    if (blur <= 0) return URL.createObjectURL(original)
    const bitmap = await decode(original)
    try {
      return URL.createObjectURL(await draw(bitmap, BLURRED_EDGE, blurPx(blur)))
    } finally {
      bitmap.close()
    }
  })()
  shown = { picture, blur, url }
  // A drawn image keeps its pixels after its URL is revoked; a new one can't load from it.
  void before?.url.then((old) => setTimeout(() => URL.revokeObjectURL(old), 2_000)).catch(() => {})
  return url
}
