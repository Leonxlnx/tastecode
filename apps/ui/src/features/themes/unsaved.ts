/**
 * A theme's changes that are not saved, kept over a restart or a crash: the editor opens with them
 * again (editor.ts). One theme is edited at a time, so one is kept. Its file and its programs stand
 * in the window's storage; pictures that no file holds yet are kept on a shelf of their own.
 */
import type { ThemePicture, ThemeSelection } from '@harness/contracts'
import type { Look } from '../../theme'
import { shelf } from '../drafts/shelf'
import type { ThemeFile } from './file'

/** Not one of `yolren.theme.*`: those make another window draw its theme again (choice.ts). */
const KEY = 'yolren.theme-unsaved'

export type Unsaved = {
  id: string
  file: ThemeFile
  programs: Readonly<Record<string, string>>
  pictures: readonly ThemePicture[]
  look: Look
  /** The theme's files as they were when these changes were made. */
  known: string
  /** For a new theme, what was chosen before it was made. */
  fresh?: ThemeSelection | undefined
}

const blobs = shelf<Blob>('theme-pictures')
/** What the storage holds, so nothing is written twice, and the pictures on the shelf. */
let written: string | null | undefined
const shelved = new Set<string>()

export function keepUnsaved(one: Unsaved, pictures: ReadonlyMap<string, Blob>) {
  for (const [name, blob] of pictures) {
    if (shelved.has(name)) continue
    shelved.add(name)
    void blobs.put(name, blob)
  }
  const text = JSON.stringify(one)
  if (text === written) return
  try {
    localStorage.setItem(KEY, text)
    written = text
  } catch {
    // Full, or off: the changes last as long as the window does.
  }
}

/** Lets go of a theme's changes. Those of another one stay: they have not been opened yet. */
export function forgetUnsaved(id: string) {
  if (written === null) return
  const kept = unsavedTheme()
  if (kept && kept.id !== id) return
  written = null
  shelved.clear()
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Off: there was nothing in it.
  }
  void blobs.keys().then((names) => {
    // Another picture may be there by now.
    for (const name of names) if (!shelved.has(name)) void blobs.drop(name)
  })
}

/** What was kept, without its pictures; nothing when it cannot be read. */
export function unsavedTheme(): Unsaved | undefined {
  try {
    const one = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Unsaved> | null
    if (typeof one?.id !== 'string' || typeof one.known !== 'string') return undefined
    const { file, programs, pictures } = one
    if (!file || typeof file !== 'object' || !programs || !Array.isArray(pictures)) return undefined
    return { ...(one as Unsaved), look: one.look === 'light' ? 'light' : 'dark' }
  } catch {
    return undefined
  }
}

/** The pictures of it that no file holds yet. */
export async function unsavedPictures({ pictures }: Unsaved): Promise<Map<string, Blob>> {
  const found = new Map<string, Blob>()
  for (const { name } of pictures) {
    const blob = await blobs.get(name)
    if (blob) found.set(name, blob)
  }
  return found
}
