import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BACKGROUND_PICTURE_MAX } from '@yolren/contracts'

/**
 * The person's own background picture (Settings › Appearance › Background), kept in the app's own
 * data folder as `background.png`, `background.jpeg` or `background.webp`: the bytes the window
 * sent, after it scaled the person's file down to what a screen needs. Beside it, as
 * `background-shown.*`, the copy a window draws where that is not the picture itself (a blurred
 * one). Only a PNG, JPEG or WebP data URL of at most `BACKGROUND_PICTURE_MAX` characters whose
 * bytes start like that kind of picture is kept; anything else is refused and what is kept stays.
 *
 * Main tells the host where the folder is (`HARNESS_HOST_DATA_DIR`) and hands the page what is
 * kept (background-picture.ts); without a folder nothing is written and the picture lives as long
 * as the host.
 */

const PICTURE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/
const KINDS = ['png', 'jpeg', 'webp'] as const
type Kind = (typeof KINDS)[number]
/** The bytes of the longest data URL kept, with room for its header. */
const FILE_MAX = Math.ceil((BACKGROUND_PICTURE_MAX * 3) / 4)

const MAGIC: Record<Kind, (bytes: Buffer) => boolean> = {
  png: (bytes) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  jpeg: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  webp: (bytes) =>
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP',
}

const kindOf = (bytes: Buffer): Kind | undefined => KINDS.find((kind) => MAGIC[kind](bytes))

/** The picture's kind and bytes, when `value` is a picture the host may keep. */
export function backgroundOf(value: unknown): { kind: Kind; bytes: Buffer } | undefined {
  if (typeof value !== 'string' || value.length > BACKGROUND_PICTURE_MAX) return undefined
  const match = PICTURE.exec(value)
  if (!match) return undefined
  const kind = match[1] as Kind
  const bytes = Buffer.from(match[2]!, 'base64')
  return kindOf(bytes) === kind ? { kind, bytes } : undefined
}

const urlOf = (kind: Kind, bytes: Buffer) => `data:image/${kind};base64,${bytes.toString('base64')}`

export type BackgroundStore = {
  /** The kept picture as a data URL, or undefined. */
  load(): string | undefined
  /** Keeps `value` when it is a picture, removes the kept one for null; says whether it changed. */
  save(value: unknown): boolean
  /** Keeps `value` as the copy for drawing, or removes that for null; says whether it changed. */
  saveShown(value: unknown): boolean
  watch(send: (picture: string | undefined) => void): () => void
}

export function backgroundStore(folder: string | undefined): BackgroundStore {
  const fileOf = (kind: Kind, name = 'background') => join(folder!, `${name}.${kind}`)
  let kept: { picture: string | undefined } | null = null
  const watchers = new Set<(picture: string | undefined) => void>()

  const load = (): string | undefined => {
    if (kept) return kept.picture
    kept = { picture: undefined }
    if (!folder) return undefined
    for (const kind of KINDS) {
      const file = fileOf(kind)
      try {
        if (statSync(file).size > FILE_MAX) continue
        const bytes = readFileSync(file)
        if (kindOf(bytes) !== kind) continue
        kept = { picture: urlOf(kind, bytes) }
        break
      } catch {
        // Missing or unreadable: no picture of this kind.
      }
    }
    return kept.picture
  }

  /** Puts a picture in the place of whatever is kept under `name`; none removes it. */
  const put = (name: string, picture: { kind: Kind; bytes: Buffer } | null) => {
    if (!folder) return
    const clear = () => {
      for (const kind of KINDS)
        if (kind !== picture?.kind) rmSync(fileOf(kind, name), { force: true })
    }
    try {
      if (!picture) return clear()
      const file = fileOf(picture.kind, name)
      const temporary = `${file}.${process.pid}.tmp`
      try {
        mkdirSync(folder, { recursive: true })
        writeFileSync(temporary, picture.bytes, { mode: 0o600 })
        renameSync(temporary, file)
      } catch (error) {
        rmSync(temporary, { force: true })
        throw error
      }
      clear()
    } catch (error) {
      console.warn('[host] could not keep the background picture', error)
    }
  }

  const save = (value: unknown): boolean => {
    const picture = value === null ? null : backgroundOf(value)
    if (picture === undefined) return false
    kept = { picture: picture ? (value as string) : undefined }
    // The copy belongs to the picture before: gone first, so it can never be drawn for this one.
    put('background-shown', null)
    put('background', picture)
    for (const watcher of watchers) watcher(kept.picture)
    return true
  }

  const saveShown = (value: unknown): boolean => {
    const picture = value === null ? null : backgroundOf(value)
    if (picture === undefined) return false
    put('background-shown', picture)
    return true
  }

  return {
    load,
    save,
    saveShown,
    watch(send) {
      send(load())
      watchers.add(send)
      return () => {
        watchers.delete(send)
      }
    },
  }
}

/** The host's one store: every window it serves hears every change. */
let shared: BackgroundStore | null = null
export const hostBackground = () =>
  (shared ??= backgroundStore(process.env['HARNESS_HOST_DATA_DIR']))
