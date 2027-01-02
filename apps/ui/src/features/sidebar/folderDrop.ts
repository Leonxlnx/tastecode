import { useEffect, useRef, useState, type DragEvent } from 'react'
import type { DroppedThing } from '@yolren/contracts'
import { quoted } from '../../names'
import { openFolders, projectAt } from '../../workspace'
import { placeProjects, setDropFolder } from '../folders/folders'
import { sayNotice } from './store'

/**
 * Folders dropped from the system's file manager anywhere on the window become projects. What has
 * a use of its own for a drop (the chat box attaches it, a picture is replaced by it) takes it
 * first and prevents its default, and nothing here answers there.
 *
 * What a dropped thing is, is the desktop shell's to say (`dropped` checks the disk in the trusted
 * process). While the drag is still over the window nothing on the disk can be read, so a thing
 * counts as a folder when it might be one: the system gives it no type. A drag of only typed
 * files (a picture, a text file) goes where files go. One that turns out to be a file after all
 * goes to the chat box too, as it would have there.
 */

/** The types of files that folders are named like: `three.js` is typed as a script, folder or not. */
const NAMED_LIKE_A_FILE = /^text\/|mpeg-tts$/

/**
 * How many things of this drag may be folders; 0: none, or no shell that could open them. Where
 * files have no use (`only`), one that is named like a file may be a folder too. Once they are
 * dropped the engine tells a folder by itself, whatever it is called.
 */
export function foldersIn(transfer: DataTransfer | null, only = false): number {
  if (!transfer || !Array.from(transfer.types).includes('Files')) return 0
  if (typeof shell()?.dropped !== 'function') return 0
  const items = Array.from(transfer.items ?? [])
  // No list of items to read (an older engine): offered, and the shell sorts it out.
  if (items.length === 0) return 1
  const files = items.filter((item) => item.kind === 'file')
  const folders = files.filter((item) => item.type === '' || item.webkitGetAsEntry?.()?.isDirectory)
  if (folders.length || !only) return folders.length
  return files.filter((item) => NAMED_LIKE_A_FILE.test(item.type)).length
}

const shell = () => (typeof window === 'undefined' ? undefined : window.yolren)

/** What a drop here does, the chat box's own included. */
export function dropWords({
  folders,
  attach,
  into,
}: Pick<FolderDrag, 'folders' | 'attach' | 'into'>): string {
  const does = attach ? 'Attach' : 'Open'
  const what = folders === 1 ? `${does} folder` : `${does} ${folders} folders`
  return into ? `${what} in ${into.name}` : what
}

const ONE: Record<NonNullable<DroppedThing['why']>, string> = {
  file: 'is a file, not a folder.',
  missing: 'isn’t there any more.',
  unreadable: 'couldn’t be opened. Check its drive, network or permissions.',
}
const MANY: Record<NonNullable<DroppedThing['why']>, string> = {
  file: 'are files, not folders.',
  missing: 'aren’t there any more.',
  unreadable: 'couldn’t be opened. Check their drive, network or permissions.',
}

/** What is said about the things that were not opened; nothing when all of them were. */
export function notOpenedWords(things: readonly DroppedThing[]): string {
  const left = things.filter((thing) => thing.why !== undefined)
  if (!left.length) return ''
  if (left.length === 1) return `${quoted(left[0]!.name || 'That')} ${ONE[left[0]!.why!]}`
  const whys = new Set(left.map((thing) => thing.why!))
  if (whys.size === 1) return `${left.length} of them ${MANY[left[0]!.why!]}`
  return `${left.length} of them couldn’t be opened: they are files, gone or can’t be read.`
}

export type FolderDrag = {
  /** How many of what is dragged may be folders. */
  folders: number
  /** Over the sidebar rather than the page beside it. */
  side: boolean
  /** The folder in the sidebar they would go into. */
  into?: { id: string; name: string } | undefined
  /** There is a chat box on the page, which would attach them. */
  box: boolean
  /** Over that chat box: it takes them, and only the words are said here. */
  attach: boolean
}

/** What has the whole window for as long as it is up, with no place behind it to drop on. */
const COVERED = '.yl-np:not([data-closing]), dialog[open]'

/**
 * The window's handlers for dragged folders, and what is over it now. `onDropped` gets the project
 * that is shown (the first folder's; none when none was one) and the files among what was
 * dropped, and says whether a chat box took those.
 */
export function useFolderDrop(onDropped: (project: string | undefined, files: File[]) => boolean) {
  const [over, setOver] = useState<FolderDrag | null>(null)
  const dropped = useRef(onDropped)
  dropped.current = onDropped

  const intoNow = over?.into?.id ?? null
  useEffect(() => {
    setDropFolder(intoNow)
    return () => setDropFolder(null)
  }, [intoNow])

  // A drag that ends without a word (what it was over went away, say) leaves no event. The pointer
  // tells nothing for as long as one goes on, so its next move says that this one is over.
  const dragged = over !== null
  useEffect(() => {
    if (!dragged) return
    const gone = () => setOver(null)
    window.addEventListener('pointermove', gone)
    return () => window.removeEventListener('pointermove', gone)
  }, [dragged])

  const on = (e: DragEvent): FolderDrag | null => {
    const target = e.target instanceof Element ? e.target : null
    const attach = !!target?.closest('form.yl-chat')
    const side = !!target?.closest('.nd-rail')
    const folders = e.defaultPrevented && !attach ? 0 : foldersIn(e.dataTransfer, side)
    if (!folders || document.querySelector(COVERED)) return null
    const around = target?.closest<HTMLElement>('[data-folder]')
    const id = around?.dataset['folder']
    return {
      folders,
      side,
      ...(id === undefined
        ? {}
        : { into: { id, name: around!.querySelector('.yl-cproj__name')?.textContent ?? '' } }),
      box: attach || !!document.querySelector('.yl-page[data-on] .yl-chat__field'),
      attach,
    }
  }
  const show = (e: DragEvent) => {
    const now = on(e)
    if (now && !now.attach) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    }
    // Many times a second while the pointer moves: the same thing said again draws nothing.
    setOver((was) =>
      was &&
      now &&
      was.folders === now.folders &&
      was.side === now.side &&
      was.into?.id === now.into?.id &&
      was.box === now.box &&
      was.attach === now.attach
        ? was
        : now,
    )
  }

  return {
    over,
    handlers: {
      onDragEnter: show,
      onDragOver: show,
      onDragLeave: (e: DragEvent) => {
        // Out of the window, or onto a web page in it, which hears of the drag itself.
        const to = e.relatedTarget as Element | null
        if (!to || to.matches?.('webview, iframe')) setOver(null)
      },
      onDrop: (e: DragEvent) => {
        const now = on(e)
        setOver(null)
        if (!now || now.attach) return
        e.preventDefault()
        // Read in the drop event itself: the files go with it.
        void open(Array.from(e.dataTransfer.files), now.side, now.into?.id ?? null, dropped.current)
      },
    },
  }
}

/** What each of them is; shorter than what was asked where the shell can't look at the rest. */
async function lookAt(files: File[]): Promise<DroppedThing[]> {
  const things: DroppedThing[] = []
  // It looks at so many at a time and leaves the others out.
  while (things.length < files.length) {
    const some = await shell()
      ?.dropped?.(files.slice(things.length))
      .catch(() => undefined)
    if (!some?.length) break
    things.push(...some)
  }
  return things
}

/** The folders among dropped files, for a place that takes only those. */
export async function foldersOf(files: File[]): Promise<string[]> {
  return (await lookAt(files)).flatMap((one) => (one.folder ? [one.folder] : []))
}

async function open(
  files: File[],
  side: boolean,
  into: string | null,
  onDropped: (project: string | undefined, files: File[]) => boolean,
) {
  const looked = await lookAt(files)
  const things = files.map((file, i): DroppedThing => {
    const thing = looked[i]
    return thing ? { ...thing, name: thing.name || file.name } : { name: file.name, why: 'file' }
  })
  const folders = things.flatMap((one) => (one.folder ? [one.folder] : []))
  // First their place, so that they come up where they stay.
  if (into !== null && folders.length)
    placeProjects(
      folders.map((path) => projectAt(path) ?? path),
      into,
    )
  const project = await openFolders(folders)
  // On the sidebar only folders have a meaning.
  const plain = side ? [] : files.filter((_, i) => things[i]!.why === 'file')
  const taken = onDropped(project, plain)
  const words = notOpenedWords(
    taken && plain.length ? things.filter((one) => one.why !== 'file') : things,
  )
  if (words) sayNotice(words)
}

/* ---------- Files among them ---------- */

const boxes = new Map<Element, (files: File[]) => void>()

/** A chat box, by its field, that takes files dropped beside it. Returns how it stops. */
export function takesFiles(field: Element, take: (files: File[]) => void): () => void {
  boxes.set(field, take)
  return () => {
    if (boxes.get(field) === take) boxes.delete(field)
  }
}

/** Gives files to the chat box with this field; false when it takes none. */
export function giveFiles(field: Element | null, files: File[]): boolean {
  const take = field ? boxes.get(field) : undefined
  take?.(files)
  return !!take
}
