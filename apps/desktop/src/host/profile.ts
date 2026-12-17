import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Profile } from '@yolren/contracts'

/**
 * The user's name and picture for the profile page (the designer's `host/profile.ts`), kept in
 * the app's own data folder as `profile.json`: `{ "name": string, "picture"?: data URL }`. The
 * picture is what the page's crop sheet drew from a file the user picked (256 px square), so
 * it's never fetched from anywhere; only a PNG, JPEG or WebP data URL of at most
 * `PICTURE_MAX` characters whose bytes start like that kind of picture is kept.
 *
 * Main tells the host where the folder is (`HARNESS_HOST_DATA_DIR`); without it nothing is
 * written and the profile lives as long as the host.
 */

export const NAME_MAX = 60
export const PICTURE_MAX = 600_000
const PICTURE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/
const FILE_MAX = PICTURE_MAX + 4_096

const MAGIC: Record<string, (bytes: Buffer) => boolean> = {
  png: (bytes) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  jpeg: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  webp: (bytes) =>
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP',
}

/** A picture the profile may keep, or undefined. */
export function pictureOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > PICTURE_MAX) return undefined
  const match = PICTURE.exec(value)
  if (!match) return undefined
  const head = Buffer.from(match[2]!.slice(0, 24), 'base64')
  return MAGIC[match[1]!]?.(head) ? value : undefined
}

/** Whatever was sent or read, as a profile: a tidy name, and a picture only when it's one. */
export function profileOf(value: unknown): Profile {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const name =
    typeof raw['name'] === 'string'
      ? raw['name'].replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
      : ''
  const picture = pictureOf(raw['picture'])
  return picture ? { name, picture } : { name }
}

export type ProfileStore = {
  load(): Profile
  save(value: unknown): void
  watch(send: (profile: Profile) => void): () => void
}

export function profileStore(folder: string | undefined): ProfileStore {
  const file = folder ? join(folder, 'profile.json') : undefined
  let kept: Profile | null = null
  const watchers = new Set<(profile: Profile) => void>()

  const load = (): Profile => {
    if (kept) return kept
    kept = { name: '' }
    if (!file) return kept
    try {
      const text = readFileSync(file, 'utf8')
      if (text.length <= FILE_MAX) kept = profileOf(JSON.parse(text))
    } catch {
      // Missing or unreadable: an empty profile, and the next save writes a good file.
    }
    return kept
  }

  const save = (value: unknown) => {
    const profile = profileOf(value)
    kept = profile
    if (file) {
      const temporary = `${file}.${process.pid}.tmp`
      try {
        mkdirSync(folder!, { recursive: true })
        writeFileSync(temporary, JSON.stringify(profile), { mode: 0o600 })
        renameSync(temporary, file)
      } catch (error) {
        console.warn('[host] could not save the profile', error)
        rmSync(temporary, { force: true })
      }
    }
    for (const watcher of watchers) watcher(profile)
  }

  return {
    load,
    save,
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
let shared: ProfileStore | null = null
export const hostProfile = () => (shared ??= profileStore(process.env['HARNESS_HOST_DATA_DIR']))
