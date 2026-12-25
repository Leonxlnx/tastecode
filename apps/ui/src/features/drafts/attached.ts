/**
 * The files and pictures in a chat box that isn't sent, kept over a restart with its draft
 * (kept.ts): the draft names each one and says where in its words it stands, the file itself is
 * on a shelf (shelf.ts). A file on the disk that goes by its path is kept as that path. A picture
 * is kept whole, also one from the disk: a page can't open a file by its path again.
 */
import { attachmentOf, type Attachment } from '../../message'
import { baseName } from '../../paths'
import { keepPath, pathOf } from '../answers/paths'
import { shelf } from './shelf'

/** One in a draft: what it is kept under, and how many characters of the draft are before it. */
export type Placed = { name: string; at: number }

type Kept = { file: File; size: string; path?: string }

/** A file larger than this isn't kept, unless its path is enough. */
const LARGEST = 50 * 1024 * 1024

const files = shelf<Kept>('draft-files')
/** Those this window has put on the shelf or taken from it. */
const shelved = new Set<string>()

const byPath = ({ kind, file }: Exclude<Attachment, { kind: 'mention' }>) =>
  kind === 'file' ? pathOf(file) : undefined

/** The name a box's chip is kept under, given to it once; '' for one that can't be kept. */
export function keptName(chip: HTMLElement, item: Attachment | undefined): string {
  const has = chip.dataset['kept']
  if (has !== undefined || !item || item.kind === 'mention') return has ?? ''
  const fits = item.file.size <= LARGEST || byPath(item) !== undefined
  return (chip.dataset['kept'] = fits ? crypto.randomUUID() : '')
}

/** Puts a file on the shelf, once a draft names it (`tidy` takes off what none does). */
export function shelve(name: string, item: Attachment) {
  if (shelved.has(name) || item.kind === 'mention') return
  shelved.add(name)
  const { file, size } = item
  const path = pathOf(file)
  const kept = byPath(item) ? new File([], file.name, { type: file.type }) : file
  void files.put(name, { file: kept, size, ...(path ? { path } : {}) })
}

/** Puts a file on the shelf that is only known by its path, and answers with the name it is kept
    under. */
export function shelvePath(path: string): string {
  const file = new File([], baseName(path) || path)
  keepPath(file, path)
  const name = crypto.randomUUID()
  shelve(name, { ...attachmentOf(file), size: '' })
  return name
}

/** A file from the shelf, to go into a box again; nothing when it isn't there. */
export async function unshelve(name: string): Promise<Attachment | undefined> {
  const kept = await files.get(name)
  if (!kept) return undefined
  shelved.add(name)
  if (kept.path) keepPath(kept.file, kept.path)
  return { ...attachmentOf(kept.file), size: kept.size }
}

/** Takes off the shelf what no draft names any more (`named`: those that one does, now). */
export async function tidy(named: () => ReadonlySet<string>) {
  const names = await files.keys()
  const wanted = named()
  for (const name of names) {
    if (wanted.has(name)) continue
    shelved.delete(name)
    void files.drop(name)
  }
}
