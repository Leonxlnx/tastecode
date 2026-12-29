import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isVoiceMessage, VOICE_MESSAGE_MIME } from '@harness/contracts'
import { ensurePrivateDirectory } from './safe-command-environment.js'

export const MAX_ATTACHMENT_BYTES = 25 * 1_024 * 1_024

const MAX_BASE64_LENGTH = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4
/** The names `materializeAttachment` gives: no two files ever share one. */
const GIVEN_NAME = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}-./

/**
 * Where earlier builds kept what was attached, and where a server without a data folder
 * still does. The system cleans it at any time.
 *
 * The Linux temp folder is shared by every local user, so a fixed name there
 * could be created first by someone who can then replace attachments before
 * the agent reads them. Windows and macOS temp folders are already per user.
 */
export function temporaryAttachments(): string {
  if (process.platform === 'win32') return path.join(os.tmpdir(), 'TasteCode', 'attachments')
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  const leaf = uid === undefined ? 'tastecode-attachments' : `tastecode-attachments-${uid}`
  return path.join(os.tmpdir(), leaf)
}

export async function materializeAttachment(
  input: { name: string; data: string },
  directory: string,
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

/**
 * The files attached to messages. They lie beside the database: a chat's history and its queue
 * keep only their paths, and for a pasted picture this is the only copy.
 */
export class KeptAttachments {
  constructor(
    private readonly directory: string,
    /** Where earlier builds put them, and where the paths in older chats point. */
    private readonly earlier = temporaryAttachments(),
  ) {}

  save(input: { name: string; data: string }): Promise<string> {
    return materializeAttachment(input, this.directory)
  }

  /** The file a message names, or its copy here once the system cleaned the first away. */
  find(file: string): string {
    const name = path.basename(file)
    if (!GIVEN_NAME.test(name) || existsSync(file)) return file
    const kept = path.join(this.directory, name)
    return existsSync(kept) ? kept : file
  }

  /**
   * Brings what earlier builds kept in the system's temp folder over. Each file stays there
   * under its first name too: another copy of the app may read it by that. On one drive both
   * names are of one file, so nothing is written twice.
   */
  async carryOver(stopped: () => boolean = () => false): Promise<void> {
    if (this.earlier === this.directory) return
    const names = (await readdir(this.earlier).catch(() => [])).filter((name) =>
      GIVEN_NAME.test(name),
    )
    if (names.length === 0) return
    ensurePrivateDirectory(this.directory, 'attachment directory')
    const here = new Set(await readdir(this.directory))
    for (const name of names) {
      if (stopped()) return
      if (here.has(name)) continue
      const from = path.join(this.earlier, name)
      const to = path.join(this.directory, name)
      try {
        await link(from, to)
      } catch {
        // Another drive, or one that has no second names: a copy, named once it is whole.
        const partial = path.join(this.directory, `partial-${name}`)
        try {
          await copyFile(from, partial)
          await rename(partial, to)
        } catch (error) {
          await rm(partial, { force: true }).catch(() => {})
          // Cleaned away meanwhile: there is nothing to bring over.
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
        }
      }
    }
  }

  /** Removes the files of a deleted chat, of those paths that are files kept here. */
  async remove(files: Iterable<string>): Promise<void> {
    const names = [...files]
      .filter((file) => [this.directory, this.earlier].includes(path.dirname(file)))
      .map((file) => path.basename(file))
      .filter((name) => GIVEN_NAME.test(name))
    for (const name of names)
      for (const directory of new Set([this.directory, this.earlier]))
        await rm(path.join(directory, name), { force: true })
  }
}

/**
 * Keeps a picture that came as a data URL as a file named after what is in it, so the same
 * picture has the same path every time. Undefined for anything `readAttachment` would
 * not read back.
 */
export async function keepPicture(url: string, directory: string): Promise<string | undefined> {
  const comma = url.indexOf(',')
  const type = /^data:(image\/[a-z]+);base64$/i.exec(url.slice(0, comma))?.[1]?.toLowerCase()
  if (!type) return undefined
  const name = imageFileName(type)
  const data = url.slice(comma + 1)
  if (imageType(name) !== type || data.length > MAX_BASE64_LENGTH || !isValidBase64(data))
    return undefined

  const folder = path.join(directory, createHash('sha256').update(data).digest('hex').slice(0, 32))
  const target = path.join(folder, name)
  if (await stat(target).catch(() => undefined)) return target
  await mkdir(folder, { recursive: true, mode: 0o700 })
  // Named only once it is whole: a file that is there is taken to be the picture.
  const partial = `${target}.${randomUUID()}`
  try {
    await writeFile(partial, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 })
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {})
    // Windows refuses a name another read of the same picture has just given out.
    if (!(await stat(target).catch(() => undefined))) throw error
  }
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
 * An attached image's or voice message's bytes, for a client that cannot read this
 * computer's files. Any other file, and one over the attachment size, is refused.
 */
export async function readAttachment(file: string): Promise<{ mimeType: string; data: string }> {
  const mimeType = imageType(file) ?? (isVoiceMessage(file) ? VOICE_MESSAGE_MIME : undefined)
  if (!mimeType) throw new Error('only images and voice messages can be read')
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
