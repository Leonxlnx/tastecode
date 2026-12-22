import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ensurePrivateDirectory } from './safe-command-environment.js'

export const MAX_ATTACHMENT_BYTES = 25 * 1_024 * 1_024

const MAX_BASE64_LENGTH = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4
const DEFAULT_DIRECTORY = attachmentDirectory()

/**
 * The Linux temp folder is shared by every local user, so a fixed name there
 * could be created first by someone who can then replace attachments before
 * the agent reads them. Windows and macOS temp folders are already per user.
 */
function attachmentDirectory(): string {
  if (process.platform === 'win32') return path.join(os.tmpdir(), 'TasteCode', 'attachments')
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  const leaf = uid === undefined ? 'tastecode-attachments' : `tastecode-attachments-${uid}`
  return path.join(os.tmpdir(), leaf)
}

export async function materializeAttachment(
  input: { name: string; data: string },
  directory = DEFAULT_DIRECTORY,
): Promise<string> {
  if (input.data.length > MAX_BASE64_LENGTH) {
    throw new Error('attachment exceeds the 25 MB limit')
  }
  if (!isValidBase64(input.data)) {
    throw new Error('attachment data is not valid base64')
  }

  const bytes = Buffer.from(input.data, 'base64')
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error('attachment exceeds the 25 MB limit')
  }

  ensurePrivateDirectory(directory, 'attachment directory')
  const target = path.join(directory, `${randomUUID()}-${safeFileName(input.name)}`)
  await writeFile(target, bytes, { flag: 'wx', mode: 0o600 })
  return target
}

const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
} as const satisfies Record<string, string>

function imageType(file: string): string | undefined {
  const extension = path.extname(file).toLowerCase()
  return Object.hasOwn(IMAGE_TYPES, extension)
    ? IMAGE_TYPES[extension as keyof typeof IMAGE_TYPES]
    : undefined
}

/**
 * An attached image's bytes, for a client that cannot read this computer's
 * files. Anything that is not an image file of attachment size is refused.
 */
export async function readAttachmentImage(
  file: string,
): Promise<{ mimeType: string; data: string }> {
  const mimeType = imageType(file)
  if (!mimeType) throw new Error('only images can be read')
  const info = await stat(file)
  if (!info.isFile()) throw new Error('the attachment is not a file')
  if (info.size > MAX_ATTACHMENT_BYTES) throw new Error('attachment exceeds the 25 MB limit')
  return { mimeType, data: (await readFile(file)).toString('base64') }
}

function isValidBase64(value: string): boolean {
  if (value.length % 4 !== 0) return false
  let contentLength = value.length
  while (contentLength > 0 && value.charCodeAt(contentLength - 1) === 61) contentLength -= 1
  if (value.length - contentLength > 2) return false

  for (let index = 0; index < contentLength; index += 1) {
    const code = value.charCodeAt(index)
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47
    if (!valid) return false
  }
  return true
}

export function imageFileName(mimeType: string): string {
  switch (mimeType.toLowerCase().split(';', 1)[0]?.trim()) {
    case 'image/jpeg':
      return 'image.jpg'
    case 'image/gif':
      return 'image.gif'
    case 'image/webp':
      return 'image.webp'
    case 'image/bmp':
      return 'image.bmp'
    case 'image/heic':
      return 'image.heic'
    case 'image/heif':
      return 'image.heif'
    case 'image/svg+xml':
      return 'image.svg'
    case 'image/avif':
      return 'image.avif'
    case 'image/tiff':
      return 'image.tiff'
    case 'image/x-icon':
    case 'image/vnd.microsoft.icon':
      return 'image.ico'
    default:
      return 'image.png'
  }
}

function safeFileName(name: string): string {
  const leaf = name.replaceAll('\\', '/').split('/').pop() ?? ''
  const cleaned = leaf
    .normalize('NFC')
    // oxlint-disable-next-line no-control-regex -- File names must reject control bytes.
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '-')
    .replace(/^\.+/, '')
    .trim()
  return cleaned.slice(0, 160) || 'attachment'
}
