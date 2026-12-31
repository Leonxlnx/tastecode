/**
 * The person's own background picture on its way to the page (Settings › Appearance). The host
 * keeps it in the app's data folder (host/background.ts); a window draws it from
 * `tastecode-attachment://background/<id>`, the scheme the page's security policy already allows for
 * pictures. The address names no file: whatever stands behind `background/`, the answer is the one
 * picture the app keeps, so the page cannot read anything else through it.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { NativeImage, Size } from 'electron'
import { ATTACHMENT_PREVIEW_SCHEME } from './attachment-preview.js'

const KINDS = ['webp', 'jpeg', 'png'] as const

/** Whether an address of the scheme asks for the kept background. */
export function asksForBackground(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === `${ATTACHMENT_PREVIEW_SCHEME}:` && url.hostname === 'background'
  } catch {
    return false
  }
}

/** The kept file a window draws: the copy made for drawing, else the picture itself. */
export async function keptBackground(
  folder: string,
): Promise<{ path: string; mimeType: string; size: number } | undefined> {
  for (const name of ['background-shown', 'background'])
    for (const kind of KINDS) {
      const file = path.join(folder, `${name}.${kind}`)
      try {
        const info = await stat(file)
        if (info.isFile() && info.size > 0)
          return { path: file, mimeType: `image/${kind}`, size: info.size }
      } catch {
        // Not of this kind.
      }
    }
  return undefined
}

export async function backgroundResponse(folder: string, request: Request): Promise<Response> {
  const kept = await keptBackground(folder)
  if (!kept) return new Response(null, { status: 404 })
  const headers = {
    // The page gives every picture an address of its own.
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Content-Length': String(kept.size),
    'Content-Type': kept.mimeType,
    'X-Content-Type-Options': 'nosniff',
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  const stream = createReadStream(kept.path)
  // A file that goes while it is read is a picture that did not come, never an error of the app.
  stream.on('error', () => stream.destroy())
  request.signal.addEventListener('abort', () => stream.destroy(), { once: true })
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: 200, headers })
}

/** Pictures the page's own engine cannot open and a system often can. */
const SYSTEM_ONLY = new Set(['.heic', '.heif', '.hif'])
/** The longest edge asked for; Windows gives none larger than its own steps. */
const EDGES = [3840, 2560, 1920, 1024]

/**
 * A picture only the system can read (an iPhone's HEIC), as a data URL of a JPEG; undefined where
 * it cannot either: a Windows without the HEIF add-on, Linux.
 */
export async function pictureBySystem(
  file: unknown,
  thumbnail: (file: string, size: Size) => Promise<NativeImage>,
): Promise<string | undefined> {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0')) return undefined
  // Looking a file up on another computer signs in there: only this one's.
  if (/^[\\/]{2}/.test(file)) return undefined
  if (!SYSTEM_ONLY.has(path.extname(file).toLowerCase())) return undefined
  for (const edge of EDGES) {
    try {
      const image = await thumbnail(file, { width: edge, height: edge })
      if (!image.isEmpty()) return `data:image/jpeg;base64,${image.toJPEG(92).toString('base64')}`
    } catch {
      // Too large for this system, or no picture it knows: the next smaller one says which.
    }
  }
  return undefined
}
