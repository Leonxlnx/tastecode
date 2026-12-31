/**
 * A picture somebody hands over as the app's background, made ready once: opened, turned as the
 * camera held it, scaled down to what a large screen needs and written anew, which also drops where
 * it was taken. The window never reads the file system and nothing leaves the computer. What the
 * page cannot open by itself (an iPhone's HEIC) the desktop shell asks the system for.
 */
import { BACKGROUND_PICTURE_MAX } from '@yolren/contracts'
import type { Size } from './place'
import { toneOf, type Tone } from './veil'

/** The largest file that is opened. */
export const FILE_MAX = 80 * 1024 * 1024
/** Beyond this a picture takes more memory to open than a small computer has to spare. */
const PIXELS_MAX = 220_000_000
/** The kept copy is as sharp as this screen needs it, and at least this. */
const AT_LEAST: Size = { width: 2560, height: 1600 }
/** Its most pixels, and the longest edge every graphics card can draw. */
const KEPT_PIXELS = 10_000_000
export const KEPT_EDGE = 8000
/** Shorter than this there is nothing to see in it. */
const SHORTEST = 64
/** The placeholder's longest edge: a few hundred bytes that are there before the picture is. */
const SMALL_EDGE = 48
/** The copy that is measured for the veil. */
const MEASURED_EDGE = 1000
/** Settings draws it this large in its small windows. */
export const PREVIEW_EDGE = 900

/** Why a picture was not taken, in words for the person. */
export class PictureError extends Error {}

const NOT_ONE = 'Choose a picture, like a JPEG, PNG or WebP.'
const UNREADABLE = 'That picture could not be opened.'
const TOO_LARGE = 'That picture is too large. Try a smaller copy.'

const isHeic = (file: File) =>
  /^image\/hei[cf]/.test(file.type) || /\.(heic|heif|hif)$/i.test(file.name)

/** What can be said before a file is opened; undefined when it may be tried. */
export function fileProblem(file: File): string | undefined {
  if (!isHeic(file) && (!file.type.startsWith('image/') || file.type.startsWith('image/svg')))
    return NOT_ONE
  if (file.size === 0) return 'That file is empty.'
  if (file.size > FILE_MAX) return 'Choose a picture under 80 MB.'
  return undefined
}

/** The size of the kept copy: sharp on `screen` (its real pixels), never larger than the picture. */
export function keptSize(picture: Size, screen: Size): Size {
  const cover = (at: Size) => Math.max(at.width / picture.width, at.height / picture.height)
  const scale = Math.min(
    1,
    Math.max(cover(AT_LEAST), cover(screen)),
    Math.sqrt(KEPT_PIXELS / (picture.width * picture.height)),
    KEPT_EDGE / Math.max(picture.width, picture.height),
  )
  return {
    width: Math.max(1, Math.round(picture.width * scale)),
    height: Math.max(1, Math.round(picture.height * scale)),
  }
}

const inside = (size: Size, edge: number): Size => {
  const scale = Math.min(1, edge / Math.max(size.width, size.height))
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  }
}

function canvas(size: Size) {
  const made = new OffscreenCanvas(size.width, size.height)
  const context = made.getContext('2d', { willReadFrequently: false })
  if (!context) throw new PictureError('This window cannot draw pictures.')
  context.imageSmoothingQuality = 'high'
  return { made, context }
}

function scaled(source: ImageBitmap, size: Size) {
  const { made, context } = canvas(size)
  context.drawImage(source, 0, 0, size.width, size.height)
  return made
}

export const dataUrlOf = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new PictureError(UNREADABLE))
    reader.readAsDataURL(blob)
  })

export function blobOf(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  const type = dataUrl.slice(5, dataUrl.indexOf(';'))
  const text = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return new Blob([bytes], { type })
}

/** Its size as it is shown, turned as the camera held it, without decoding all of it. */
async function sizeOf(file: Blob): Promise<Size> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise((done, failed) => {
      image.onload = done
      image.onerror = () => failed(new PictureError(UNREADABLE))
      image.src = url
    })
    return { width: image.naturalWidth, height: image.naturalHeight }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function opened(file: Blob, size: Size): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, {
      resizeWidth: size.width,
      resizeHeight: size.height,
      resizeQuality: 'high',
    })
  } catch {
    throw new PictureError(UNREADABLE)
  }
}

async function written(source: OffscreenCanvas, quality: number): Promise<Blob> {
  const webp = await source.convertToBlob({ type: 'image/webp', quality })
  return webp.type === 'image/webp' ? webp : source.convertToBlob({ type: 'image/png' })
}

/** What there is to know about `source` for the veil over it (veil.ts). */
export function measured(source: ImageBitmap | OffscreenCanvas): Tone {
  const size = inside(source, MEASURED_EDGE)
  const { context } = canvas(size)
  // Not smoothed: each pixel is one of the picture's own, so a fine pattern stays black and white.
  context.imageSmoothingEnabled = false
  context.drawImage(source, 0, 0, size.width, size.height)
  return toneOf(context.getImageData(0, 0, size.width, size.height).data, size.width)
}

function seeThrough(small: OffscreenCanvas): boolean {
  const { data } = small.getContext('2d')!.getImageData(0, 0, small.width, small.height)
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 250) return true
  return false
}

export interface Ready {
  /** The kept copy, and it again as the host takes it. */
  blob: Blob
  dataUrl: string
  size: Size
  tone: Tone
  /** A placeholder of a few hundred bytes, for before the picture is there; none under a clear one. */
  small: string
  /** A copy for the small windows of Settings. */
  preview: Blob
  /** Too small to be sharp behind a window. */
  soft: boolean
}

/** Opens a dropped, pasted or picked file. Throws a PictureError with what to tell the person. */
export async function preparePicture(file: File): Promise<Ready> {
  const problem = fileProblem(file)
  if (problem) throw new PictureError(problem)
  let picture: Blob = file
  if (isHeic(file)) {
    const url = await window.yolren?.pictureOf?.(file)
    if (!url)
      throw new PictureError('This computer cannot open HEIC pictures. Save it as a JPEG first.')
    picture = blobOf(url)
  }
  const natural = await sizeOf(picture)
  if (natural.width * natural.height > PIXELS_MAX) throw new PictureError(TOO_LARGE)
  if (Math.min(natural.width, natural.height) < SHORTEST)
    throw new PictureError('That picture is too small. Choose a larger one.')
  const sharp = devicePixelRatio || 1
  const on = { width: screen.width * sharp, height: screen.height * sharp }
  const size = keptSize(natural, on)
  const bitmap = await opened(picture, size)
  try {
    const whole = scaled(bitmap, size)
    let [blob, dataUrl] = [await written(whole, 0.86), '']
    for (const quality of [0.7, 0.5]) {
      dataUrl = await dataUrlOf(blob)
      if (dataUrl.length <= BACKGROUND_PICTURE_MAX) break
      blob = await written(whole, quality)
      dataUrl = await dataUrlOf(blob)
    }
    if (dataUrl.length > BACKGROUND_PICTURE_MAX) throw new PictureError(TOO_LARGE)
    const small = scaled(bitmap, inside(size, SMALL_EDGE))
    return {
      blob,
      dataUrl,
      size,
      tone: measured(bitmap),
      // Under a see-through picture it would be seen for good, as a soft double.
      small: seeThrough(small) ? '' : await dataUrlOf(await written(small, 0.6)),
      preview: await written(scaled(bitmap, inside(size, PREVIEW_EDGE)), 0.8),
      soft: Math.max(on.width / natural.width, on.height / natural.height) > 1.9,
    }
  } finally {
    bitmap.close()
  }
}

/** px of blur on the screen for a setting of 0-100: fine steps first, a wash of colour at the end. */
export const blurPx = (blur: number) => 44 * (Math.min(100, Math.max(0, blur)) / 100) ** 1.5

/**
 * A blurred copy of `source`, at most `edge` long; `width` is how wide the picture is drawn, in the
 * page's pixels. Baked once, so the page only ever draws a plain picture and nothing is worked out
 * again while something moves in front of it.
 */
export async function blurred(source: ImageBitmap, blur: number, width: number, edge: number) {
  const size = inside(source, edge)
  const px = (blurPx(blur) * size.width) / Math.max(1, width)
  const bleed = Math.ceil(px * 3)
  // A blur mixes in what lies past the edge. A slightly larger copy lies there, so the picture's
  // own colours go on and no pale rim comes in, and nothing in the picture moves.
  const wide = canvas({ width: size.width + bleed * 2, height: size.height + bleed * 2 })
  wide.context.drawImage(source, 0, 0, wide.made.width, wide.made.height)
  wide.context.clearRect(bleed, bleed, size.width, size.height)
  wide.context.drawImage(source, bleed, bleed, size.width, size.height)
  const { made, context } = canvas(size)
  context.filter = `blur(${px}px)`
  context.drawImage(wide.made, -bleed, -bleed)
  return { blob: await written(made, 0.84), tone: measured(made) }
}
