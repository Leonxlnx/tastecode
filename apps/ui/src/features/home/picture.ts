/**
 * A picture the user hands over as a reference for a headline of their own (MakeOne.tsx): checked,
 * decoded and scaled down once on a canvas, which also drops its EXIF data, GPS position included. The
 * window never reads the file system, and nothing leaves the computer until it is sent.
 */

/** The longest data URL that is kept. */
const KEPT_MAX = 8_000_000

export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
/** The biggest file accepted. */
export const PICTURE_FILE_MAX = 50 * 1024 * 1024
/** Longest edge of the kept copy, in pixels. */
export const PICTURE_EDGE = 2560

export class PictureError extends Error {}

/** Why a picked file cannot be used, or undefined when it may be tried. */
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

/** `bitmap` drawn at most `edge` px long, as a WebP (PNG where WebP can't be made). */
async function draw(bitmap: ImageBitmap, edge: number): Promise<Blob> {
  const size = fitWithin(bitmap.width, bitmap.height, edge)
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')
  if (!context) throw new PictureError('This window cannot draw pictures.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, size.width, size.height)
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
export async function preparePicture(file: File, edge = PICTURE_EDGE): Promise<string> {
  const problem = pictureProblem(file)
  if (problem) throw new PictureError(problem)
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  if (!looksLikePicture(head)) throw new PictureError('That picture could not be opened.')
  const bitmap = await decode(file)
  try {
    const url = await dataUrlOf(await draw(bitmap, edge))
    if (url.length > KEPT_MAX) throw new PictureError('That picture is too big.')
    return url
  } finally {
    bitmap.close()
  }
}
