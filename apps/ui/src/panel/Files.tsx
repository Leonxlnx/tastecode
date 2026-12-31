import type { Change, FileEntry } from '@yolren/contracts'
import {
  lazy,
  Suspense,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { ChoiceMenu, type Action, type Choice } from '../ChoiceMenu'
import { play, QUICK_LEAVE, snapshot, stillCopy, type Snapshot } from '../flip'
import {
  copyEntry,
  createEntry,
  host,
  listFolder,
  readChanges,
  readFile,
  renameEntry,
  revealEntry,
  trashEntry,
  writeFile,
  type FileView,
} from '../host'
import {
  ArrowIcon,
  BrowserIcon,
  CollapseIcon,
  DuplicateIcon,
  ExternalIcon,
  FileIcon,
  FilePlusIcon,
  FolderPlusIcon,
  NewFileIcon,
  PathIcon,
  PencilIcon,
  PhotoIcon,
  RefreshIcon,
  RelativePathIcon,
  SearchIcon,
  SideChatIcon,
  TrashIcon,
} from '../icons'
import { reducedMotion } from '../pages/motion'
import { ChevronIcon, FolderIcon, FolderOpenIcon, NewProjectIcon } from '../pages/NavIcons'
import { Fold } from '../Fold'
import type { PaneProps } from '../RightPanel'
import { Counts } from '../chat/Counts'
import { chatNow, useCurrentChat, useSummary } from '../chat/store'
import { among, chatFiles } from '../features/review/seen'
import { LETTER, lookPause, Skeleton, WORD } from './Changes'
import type { EditorAgent, EditorHandle } from './CodeEditor'
import {
  inEditor,
  openFile,
  opensInBrowser,
  opensWithApp,
  TARGET_KEYS,
  takeAsk,
  targetOf,
  usePanelAsk,
  type OpenFile,
  type OpenTarget,
} from '../features/links/open'
import { bytes, Empty, FittedPath, NoFolder, PaneHead, Tool, ToolFold, useFolder } from './parts'
import {
  filesFor,
  Marked,
  noteOpened,
  preloadFiles,
  QuickOpen,
  readFiles,
  useFiles,
  useFilesCut,
} from './QuickOpen'
import {
  fileDraft,
  fileDraftsIn,
  forgetFileDraft,
  forgetFileDraftsIn,
  keepFileDraft,
  moveFileDrafts,
  savedFileDraft,
} from '../features/drafts/files'
import { useAskToClose } from './leave'
import { baseName, dirName, hasSep, isInside, joinPath, relativeTo, splitPath } from '../paths'
import { REVEAL, TRASH, TRASH_KEYS, WINDOWS } from '../system'
import { openInEditor, useEditors } from '../features/editors/editors'
import { EditorIcon } from '../features/editors/EditorIcon'
import { copyText } from '../clipboard'
import { useImageMenu } from '../ImageMenu'

const CodeEditor = lazy(() => import('./CodeEditor'))

const FIRST_ENTRIES = 400
const PUSH_MS = 300
const OPEN_ON_HOVER_MS = 650
const NOTICE_MS = 3200

/** Copies a path and says so in the panel's notice, also when the clipboard refuses (the window
    not focused, no clipboard), as the other actions here say what they did. */
export const copyPath = (path: string, say: (text: string) => void): Promise<void> =>
  copyText(path).then(
    () => say('Path copied.'),
    () => say('Couldn’t copy the path.'),
  )
const DRAG_TYPE = 'application/x-yolren-path'
const FRESH_MS = 1400
const FIELD_CLOSE_MS = 160
const LANDED_MS = 320
const QUICK_CLOSE_MS = 150
const SHAKE_MS = 440
const SHAKE: Keyframe[] = [0, -9, 8, -6, 4, -2, 0].map((x) => ({ translate: `${x}px 0` }))
const CARD_IN = {
  duration: 280,
  easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
  fill: 'backwards',
} as const
const CARD_FADE_IN = { duration: 180, easing: 'ease', fill: 'backwards' } as const
const BACK_MS = 300
/** A path as the change letters are kept: one separator, one case (git writes / on Windows). */
const changeKey = (path: string) =>
  (WINDOWS ? path.toLowerCase() : path).replace(/[\\/]+/g, '/').replace(/\/$/, '')

/** The pictures the viewer shows as pictures (and the tree marks as such). */
const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/i

/** What a file is drawn as, by its name: a picture as one, every other as a file. */
const iconOf = (name: string, dir: boolean) =>
  dir ? (
    <FolderIcon size={14} />
  ) : PICTURE.test(name) ? (
    <PhotoIcon size={14} />
  ) : (
    <FileIcon size={14} />
  )

type Cover = { scale: string; origin: string }

function measureCover(card: HTMLElement): Cover {
  const row = card.parentElement!.getBoundingClientRect()
  const box = card.getBoundingClientRect()
  const left = box.left - row.left
  const right = row.right - box.right
  const top = box.top - row.top
  const bottom = row.bottom - box.bottom
  const cover = {
    scale: `${row.width / box.width} ${row.height / box.height}`,
    origin: `${left + right ? (left * box.width) / (left + right) : box.width / 2}px ${
      top + bottom ? (top * box.height) / (top + bottom) : box.height / 2
    }px`,
  }
  card.style.transformOrigin = cover.origin
  card.dataset['cover'] = cover.scale
  return cover
}

const coverOf = (card: HTMLElement | null | undefined): Cover | undefined =>
  card?.dataset['cover']
    ? { scale: card.dataset['cover'], origin: card.style.transformOrigin }
    : undefined

function runBack(row: HTMLElement | undefined, cover: Cover | undefined) {
  if (!row || !cover || reducedMotion()) return
  row.style.setProperty('--yl-cover', cover.scale)
  row.style.setProperty('--yl-cover-at', cover.origin)
  row.dataset['back'] = ''
  window.setTimeout(() => delete row.dataset['back'], BACK_MS)
}

function fieldCopy(field: HTMLElement) {
  const copy = stillCopy(field)
  copy.dataset['still'] = ''
  copy.removeAttribute('data-new')
  copy.removeAttribute('data-leaving')
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>('*')]) el.style.animation = 'none'
  const typed = field.querySelector('input')?.value
  if (typed != null) copy.querySelector('input')?.setAttribute('value', typed)
  return copy
}

const MAC = /Mac|iP/.test(navigator.platform)
const MOD = MAC ? '⌘' : 'Ctrl '

type Listing = { entries: FileEntry[]; error?: string }
/** What a folder showed as a chat of another one came up. */
type Left = {
  file: string | null
  tree: Record<string, Listing>
  openDirs: string[]
  more: string[]
  selected: string | null
  changes: FolderChanges | null
  top: number
}
type Editing =
  | { kind: 'rename'; path: string; was?: string }
  /** `press`: asked for once more, for the field that is there already. */
  | { kind: 'new'; dir: string; folder: boolean; press: number }

const join = joinPath
const parentOf = dirName
const baseOf = baseName
const inside = isInside

const UNREAD = {
  gone: 'It may have moved.',
  locked: 'Another program has it open.',
  denied: 'You don’t have permission to open it.',
  failed: 'The disk gave an error.',
} as const

/** Why a file wasn't written, from the system's code at the start of what it said. */
const UNSAVED: [RegExp, string][] = [
  [/^ENOSPC|^EDQUOT/, 'the disk is full'],
  [/^EBUSY/, 'another program has it open'],
  [/^E(?:ACCES|PERM|ROFS)/, 'you can’t change this file'],
  [/^ENOENT/, 'its folder is gone'],
]
const unsavedWords = (error: string | undefined) => {
  const why = UNSAVED.find(([code]) => code.test(error ?? ''))?.[1]
  return why ? `Couldn’t save: ${why}` : 'Couldn’t save'
}

/** How often an open file is looked at while it is in view. */
const CHECK_MS = 2000

/** Why a file can't have the name that was typed. */
function nameProblem(name: string, error: string | undefined) {
  if (error === 'exists') return `“${name}” is already here.`
  if (error !== 'name') return null
  const sign = /[<>:"|?*]/.exec(name)?.[0]
  return sign ? `A name can’t have a ${sign} in it.` : 'Windows can’t use this name.'
}

/** The files open in a viewer now, in any pane. */
const viewed = new Set<{ path: string }>()

/** What was typed in a file and not saved, unless the file says the same by now. */
function unsavedOver(path: string, view: FileView) {
  const draft = fileDraft(path)
  if (!draft || view.kind === 'binary' || view.kind === 'image') return undefined
  if (view.truncated || view.why) return undefined
  if (view.text !== draft.text) return draft
  forgetFileDraft(path)
  return undefined
}

export function FilesPane({ active, place: paneId }: PaneProps) {
  const folder = useFolder()
  const root = folder.path
  const [tree, setTree] = useState<Record<string, Listing>>({})
  const [openDirs, setOpenDirs] = useState<string[]>([])
  const [more, setMore] = useState<string[]>([])
  const [file, setFile] = useState<{
    path: string
    key: number
    view: FileView | null
    /** What was typed in it and not saved, and the file it was typed over. */
    unsaved?: { text: string; mtime?: number }
    focus?: boolean
    /** The line it was opened at (a link in a chat). */
    place?: { line: number; col?: number }
  } | null>(null)
  const [viewing, setViewing] = useState(false)
  const pushes = useRef(0)
  const [spins, setSpins] = useState(0)
  const [filter, setFilter] = useState('')
  /** The tree gives way to the list of what changed. */
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [editor] = useEditors(active)
  const [menu, setMenu] = useState<{
    path: string
    dir: boolean
    point: { x: number; y: number }
  } | null>(null)
  const menuAnchor = useRef<HTMLElement | null>(null)
  const [drop, setDrop] = useState<string | null>(null)
  const dragging = useRef<string | null>(null)
  const hoverOpen = useRef<{ dir: string; timer: number } | null>(null)
  const [notice, setNotice] = useState<{ text: string; at: number } | null>(null)
  const treeEl = useRef<HTMLDivElement>(null)
  const fieldRow = () => treeEl.current?.querySelector('.yl-tree__editing > .yl-tree__row')
  const rowOf = (path: string) =>
    [...(treeEl.current?.querySelectorAll<HTMLElement>('.yl-tree__row[data-path]') ?? [])].find(
      (row) => row.dataset['path'] === path,
    )
  const [quick, setQuick] = useState<'open' | 'closing' | null>(null)
  const viewer = useRef<ViewerHandle>(null)
  const flipFrom = useRef<Snapshot | null>(null)
  const flipField = useRef<{
    key: string
    copy: HTMLElement | null
    box?: DOMRect
    cover?: Cover | undefined
  } | null>(null)
  const letGo = useRef<{ path: string; cover: Cover | undefined } | null>(null)
  const [fresh, setFresh] = useState<string | null>(null)

  const list = async (dir: string) => {
    const listing = await listFolder(dir, root ?? '')
    setTree((all) => ({ ...all, [dir]: listing }))
    return listing
  }

  /** Reads folders again as they stand on the disk: what came or went since comes in or goes out,
      and the rest moves to its place. */
  const reread = async (dirs: string[]) => {
    const listings = await Promise.all(dirs.map((dir) => listFolder(dir, root ?? '')))
    if (shownRoot.current !== root) return
    const was = treeNow.current
    if (dirs.every((dir, i) => JSON.stringify(was[dir]) === JSON.stringify(listings[i]))) return
    if (treeEl.current) flipFrom.current = snapshot(treeEl.current)
    setTree((all) => ({ ...all, ...Object.fromEntries(dirs.map((dir, i) => [dir, listings[i]!])) }))
  }

  const settle = async (
    dirs: string[],
    change: () => void,
    landing?: { key: string; from: Element | null | undefined; field?: boolean },
  ) => {
    const unique = [...new Set(dirs)]
    const listings = await Promise.all(unique.map((dir) => listFolder(dir, root ?? '')))
    const el = treeEl.current
    if (el) {
      const extra: Snapshot = new Map()
      if (landing?.from) extra.set(landing.key, { box: landing.from.getBoundingClientRect() })
      const field = landing?.field ? el.querySelector<HTMLElement>('.yl-tree__editing') : null
      flipFrom.current = snapshot(el, extra)
      flipField.current = landing?.field
        ? {
            key: landing.key,
            copy: field && fieldCopy(field),
            box: field?.getBoundingClientRect(),
            cover: coverOf(field?.querySelector<HTMLElement>('.yl-tree__card')),
          }
        : null
    }
    setTree((all) => {
      const next = { ...all }
      unique.forEach((dir, i) => (next[dir] = listings[i]!))
      return next
    })
    change()
  }

  useLayoutEffect(() => {
    const el = treeEl.current
    const from = flipFrom.current
    if (!el || !from) return
    flipFrom.current = null
    const field = flipField.current
    flipField.current = null
    // In view before anything glides: the rows then glide by what was scrolled, too.
    if (field) rowOf(field.key)?.scrollIntoView?.({ block: 'nearest' })
    const was = field && from.get(field.key)
    const row = field ? rowOf(field.key) : undefined
    let stays = false
    if (field && was && row) {
      const now = row.getBoundingClientRect()
      stays = Math.abs(now.top - was.box.top) <= now.height / 2
      if (!stays) from.delete(field.key)
    }
    play(el, from, QUICK_LEAVE)
    if (stays) runBack(row, field?.cover)
    else if (field?.copy && field.box && !reducedMotion()) {
      const { copy, box } = field
      const origin = el.getBoundingClientRect()
      Object.assign(copy.style, {
        position: 'absolute',
        left: `${box.left - origin.left}px`,
        top: `${box.top - origin.top}px`,
        width: `${box.width}px`,
        margin: '0',
        zIndex: '3',
        pointerEvents: 'none',
      })
      el.append(copy)
      const done = () => copy.remove()
      copy
        .animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: 110,
          easing: 'ease-out',
          fill: 'forwards',
        })
        .finished.then(done, done)
    }
  })

  useLayoutEffect(() => {
    const was = letGo.current
    if (!was) return
    letGo.current = null
    runBack(rowOf(was.path), was.cover)
  })

  useEffect(() => {
    if (!fresh) return
    const timer = window.setTimeout(() => setFresh(null), FRESH_MS)
    return () => clearTimeout(timer)
  }, [fresh])

  const say = (text: string) => setNotice({ text, at: Date.now() })

  // What git says changed, as letters on the rows (and a dot on a folder that holds changes),
  // read when the folder opens and on Refresh; nothing where the folder isn't a repository.
  const [changes, setChanges] = useState<FolderChanges | null>(null)

  /** The folders this pane showed, each as it was left. */
  const been = useRef(new Map<string, Left | null>())
  const shownRoot = useRef(root)
  const treeNow = useRef(tree)
  const editingNow = useRef(editing)
  /** The open folders of the one that is up, also in the moment after another one came. */
  const openNow = useRef(openDirs)
  const viewingNow = useRef(viewing)
  useLayoutEffect(() => {
    treeNow.current = tree
    editingNow.current = editing
    openNow.current = openDirs
    viewingNow.current = viewing
  })
  const treeBox = useRef<HTMLDivElement>(null)
  /** Where the tree stood in a folder that is back, until its rows are drawn. */
  const treeTop = useRef(0)
  useLayoutEffect(() => {
    if (!treeTop.current || !treeBox.current || !root || !tree[root]) return
    treeBox.current.scrollTop = treeTop.current
    treeTop.current = 0
  })

  useEffect(() => {
    const before = shownRoot.current
    if (before && before !== root)
      been.current.set(before, {
        file: viewing ? (file?.path ?? null) : null,
        tree,
        openDirs,
        more,
        selected,
        changes,
        top: treeBox.current?.scrollTop ?? 0,
      })
    shownRoot.current = root
    // Back in a folder: as it was left, and read again below.
    const left = root ? been.current.get(root) : undefined
    setTree(left?.tree ?? {})
    setOpenDirs(left?.openDirs ?? [])
    openNow.current = left?.openDirs ?? []
    treeTop.current = left?.top ?? 0
    setMore(left?.more ?? [])
    setFile(null)
    setViewing(false)
    setSelected(left?.selected ?? null)
    // Not the last folder's: where git gives no answer nothing would take them back.
    setChanges(left?.changes ?? null)
    setEditing(null)
    setQuick(null)
    setFilter('')
    setOnlyChanged(false)
    // The file that was open there, with what was typed in it; one that is gone meanwhile only
    // where something was.
    if (left?.file) void show(left.file, false, undefined, !fileDraft(left.file))
  }, [root])

  // The first time in a folder (a new tab, a restart): the file whose text was never saved.
  useEffect(() => {
    if (!active || !root || been.current.has(root)) return
    been.current.set(root, null)
    const open = new Set([...viewed].map((one) => one.path))
    const left = fileDraftsIn(root).find((path) => !open.has(path))
    if (left) void show(left)
  }, [active, root])

  const current = useCurrentChat()
  const chat = folder.chat ? current : null
  const state = useSummary(chat)?.state
  /** Looked at again as a turn ends: what it changed is there then. */
  const working = state === 'running' || state === 'waiting'
  /** Counts the looks at the folder while a turn is at work. */
  const [looks, setLooks] = useState(0)
  /** The open folders as they are read at this look. */
  const listing = useRef<Promise<unknown>>(Promise.resolve())
  // Nothing watches the disk: it is read as the tool comes up, again and again while a turn is at
  // work (its agent makes files any moment, and can go on for hours), as the turn ends, and as the
  // window comes back from where something may have been made.
  useEffect(() => {
    if (!active || !root) return
    listing.current = reread([root, ...openNow.current]).catch(() => undefined)
    preloadFiles(root)
  }, [active, root, spins, working, looks])
  const look = useRef(() => {})
  useEffect(() => {
    look.current = () => {
      if (active && root && treeNow.current[root]) void reread([root, ...openDirs])
    }
  })
  useEffect(() => {
    const onFocus = () => look.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  useEffect(() => {
    if (!active || !root) return
    let alive = true
    let timer = 0
    const from = performance.now()
    // An open file covers the tree, and is looked at by itself.
    const lookLater = (pause: number) => {
      timer = window.setTimeout(() => {
        if (document.hidden || viewingNow.current) lookLater(pause)
        else setLooks((n) => n + 1)
      }, pause)
    }
    void readChanges(root)
      .then((data) => {
        // Git that gave no answer says nothing about the files: the letters stay as they are.
        if (!alive || data.git === 'failed') return
        if (!data.repo) return setChanges(null)
        // git names its top folder with / on Windows too: keys are written one way.
        const files = new Map<string, Change>()
        const dirs = new Map<string, boolean>()
        const top = changeKey(root)
        const named = chat === null ? [] : chatFiles(chatNow(chat).data?.items ?? [])
        const isNamed = among(named, data.root, root)
        const mine = new Set<string>()
        for (const change of data.files) {
          const key = changeKey(`${data.root}/${change.file}`)
          files.set(key, change)
          const own = isNamed(change.file)
          if (own) mine.add(key)
          for (let at = key.lastIndexOf('/'); at > top.length; at = key.lastIndexOf('/', at - 1))
            if (key.startsWith(`${top}/`)) {
              const dir = key.slice(0, at)
              dirs.set(dir, own || (dirs.get(dir) ?? false))
            }
        }
        setChanges({ top: data.root, files, dirs, mine })
      })
      .catch(() => alive && setChanges(null))
      .finally(async () => {
        // Each open folder is read, too: the next look waits for them, and longer where they are slow.
        await listing.current
        if (alive && working) lookLater(lookPause(performance.now() - from))
      })
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [active, root, spins, chat, working, looks])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  const openDir = async (dir: string) => {
    if (dir === root || openDirs.includes(dir)) return
    if (tree[dir]) void reread([dir])
    else await list(dir)
    setOpenDirs((all) => (all.includes(dir) ? all : [...all, dir]))
  }

  const toggle = async (dir: string) => {
    if (openDirs.includes(dir)) {
      setOpenDirs((all) => all.filter((one) => !inside(one, dir)))
      setSelected((now) => (now && now !== dir && inside(now, dir) ? dir : now))
      return
    }
    await openDir(dir)
  }

  /** `again`: it was open here before; gone meanwhile, the tree stays up in its place. */
  const show = async (
    path: string,
    focus = false,
    place?: { line: number; col?: number },
    again = false,
  ) => {
    if (root && inside(path, root)) noteOpened(root, relativeTo(path, root))
    pushes.current++
    const key = pushes.current
    setFile({ path, key, view: null, focus, ...(place ? { place } : {}) })
    setViewing(true)
    const read = await readFile(path, root ?? '')
    if (again && read.kind === 'missing' && !read.why) {
      if (pushes.current === key) back()
      return
    }
    const unsaved = unsavedOver(path, read)
    // A file that is gone and was being edited: its text is still here, and saving makes it.
    const view: FileView =
      unsaved && read.kind === 'missing' ? { path, kind: 'text', size: 0, text: '' } : read
    setFile((now) => (now?.key === key ? { ...now, view, ...(unsaved ? { unsaved } : {}) } : now))
  }

  useAskToClose(paneId, (then) => {
    if (!viewing || !viewer.current?.edited()) return false
    viewer.current.leave(then)
    return true
  })

  /** Back to the tree at a folder: it and every folder above it open, it selected. */
  const toFolder = (dir: string) => {
    back()
    if (!root) return
    const opened: string[] = []
    for (let at = dir; at !== root && inside(at, root); at = parentOf(at)) opened.push(at)
    setOpenDirs((all) => [...new Set([...all, ...opened])])
    for (const one of opened) if (!tree[one]) void list(one)
    setSelected(dir)
    focusRow(dir)
  }

  const back = () => {
    setViewing(false)
    const push = pushes.current
    window.setTimeout(() => {
      if (pushes.current === push) setFile(null)
    }, PUSH_MS)
  }

  const openQuick = () => {
    if (root) setQuick('open')
  }

  const closeQuick = (refocus = true) => {
    setQuick((now) => (now === 'open' ? 'closing' : now))
    window.setTimeout(() => setQuick((now) => (now === 'closing' ? null : now)), QUICK_CLOSE_MS)
    if (refocus) viewer.current?.focus()
  }

  useEffect(() => {
    if (!active || !root) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.shiftKey || !(MAC ? e.metaKey : e.ctrlKey)) return
      if (e.key.toLowerCase() !== 'p') return
      e.preventDefault()
      setQuick((now) => (now === 'open' ? 'closing' : 'open'))
      window.setTimeout(() => setQuick((now) => (now === 'closing' ? null : now)), QUICK_CLOSE_MS)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, root])

  const goTo = (relative: string, place?: { line: number; col?: number }) => {
    if (!root) return
    const path = join(root, relative)
    closeQuick(false)
    if (viewing && file?.path === path) {
      if (place) setFile((now) => now && { ...now, place })
      return viewer.current?.focus()
    }
    const go = async () => {
      setSelected(path)
      void show(path, true, place)
      let dir = root
      for (const part of relative.split('/').slice(0, -1)) {
        dir = join(dir, part)
        await openDir(dir)
      }
    }
    if (viewing && viewer.current) viewer.current.leave(() => void go())
    else void go()
  }

  // A file named in a chat (features/links), taken by the Files that's up: one in this
  // chat's folder, at its line.
  const asked = usePanelAsk('files')
  useEffect(() => {
    if (!active || !asked || !takeAsk(asked.id) || asked.root !== root) return
    // A folder: the tree, at it, it and the folders above it open.
    if (asked.dir) {
      const dir = join(root, asked.path)
      if (viewing && viewer.current) viewer.current.leave(() => toFolder(dir))
      else toFolder(dir)
      return
    }
    const { line, col } = asked
    goTo(asked.path, line ? { line, ...(col ? { col } : {}) } : undefined)
  }, [active, asked, root])

  const shows = (path: string) => {
    for (let dir = parentOf(path); root && dir !== root && inside(dir, root); dir = parentOf(dir))
      if (!openDirs.includes(dir)) return false
    return true
  }

  const targetDir = () => {
    if (!root || !selected || !inside(selected, root) || selected === root || !shows(selected))
      return root
    const isDir = tree[parentOf(selected)]?.entries.find((one) => one.name === baseOf(selected))
    return isDir?.dir ? selected : parentOf(selected)
  }

  const startNew = async (folderNew: boolean, dir = targetDir()) => {
    if (!dir) return
    const there = dir === root || openDirs.includes(dir)
    // The field stands in the tree, so the tree has to be what is there.
    setFilter('')
    setOnlyChanged(false)
    await openDir(dir)
    // What gives way to the field fades, and what it scrolls glides; not in a folder that opens.
    if (there && treeEl.current) flipFrom.current = snapshot(treeEl.current)
    setEditing((now) => ({
      kind: 'new',
      dir,
      folder: folderNew,
      press: now?.kind === 'new' ? now.press + 1 : 0,
    }))
  }

  /** Gone from the field, unless another one stands there by now. */
  const letNewGo = (own: Editing) => {
    if (editingNow.current !== own) return
    if (treeEl.current) flipFrom.current = snapshot(treeEl.current)
    setEditing(null)
  }

  const followMove = (from: string, to: string) => {
    const swap = (path: string) => (inside(path, from) ? to + path.slice(from.length) : path)
    moveFileDrafts(from, to)
    setOpenDirs((all) => all.map(swap))
    setSelected((now) => now && swap(now))
    setFile((now) => now && { ...now, path: swap(now.path) })
    setTree((all) => Object.fromEntries(Object.entries(all).map(([dir, v]) => [swap(dir), v])))
  }

  const create = async (dir: string, name: string, folderNew: boolean) => {
    const path = join(dir, name)
    const done = await createEntry(path, folderNew, root ?? '')
    if (!done.ok) return nameProblem(name, done.error) ?? 'Couldn’t make it.'
    const parts = splitPath(name)
    const ways = parts.slice(0, -1).map((_, i) => join(dir, parts.slice(0, i + 1).join('/')))
    const top = join(dir, parts[0]!)
    // In a folder that was there already it is the file that is new, not the folder.
    const landing = tree[dir]?.entries.some((one) => one.name === parts[0]) ? path : top
    const pushed = pushes.current
    await settle(
      [dir, ...ways.filter((way) => openDirs.includes(way))],
      () => {
        setEditing(null)
        setSelected(path)
        setFresh(landing)
      },
      { key: landing, from: fieldRow(), field: true },
    )
    // Another chat's folder is up by now (a click on it takes the field's focus, which makes
    // the file): opened there, it would be edited in the wrong chat.
    if (shownRoot.current !== root) return null
    for (const way of ways)
      if (!openDirs.includes(way)) {
        await list(way)
        setOpenDirs((all) => (all.includes(way) ? all : [...all, way]))
      }
    if (folderNew) {
      const on = document.activeElement
      if (!on || on === document.body || treeEl.current?.contains(on)) focusRow(path)
      return null
    }
    window.setTimeout(
      () => {
        // Not over something else that was opened meanwhile.
        if (shownRoot.current === root && pushes.current === pushed) void show(path, true)
      },
      reducedMotion() ? 0 : LANDED_MS,
    )
    return null
  }

  const rename = async (path: string, name: string) => {
    if (hasSep(name)) return 'A name can’t have a / in it.'
    const to = join(parentOf(path), name)
    const done = await renameEntry(path, to, root ?? '')
    if (!done.ok) return nameProblem(name, done.error) ?? 'Couldn’t rename it.'
    await settle(
      [parentOf(path)],
      () => {
        setEditing(null)
        followMove(path, to)
        setFresh(to)
      },
      { key: to, from: fieldRow(), field: true },
    )
    return null
  }

  const canDrop = (from: string, into: string) => into !== parentOf(from) && !inside(into, from)

  const move = async (from: string, into: string) => {
    if (!canDrop(from, into)) return
    const to = join(into, baseOf(from))
    const done = await renameEntry(from, to, root ?? '')
    if (!done.ok) {
      say(
        done.error === 'exists'
          ? `There’s already a “${baseOf(from)}” in ${into === root ? 'the top folder' : baseOf(into)}.`
          : 'Couldn’t move it.',
      )
      return
    }
    await settle(
      [parentOf(from), into],
      () => {
        followMove(from, to)
        if (into !== root) setOpenDirs((all) => (all.includes(into) ? all : [...all, into]))
        setFresh(to)
      },
      { key: to, from: rowOf(from) },
    )
  }

  const duplicate = async (path: string, dir: boolean) => {
    const at = parentOf(path)
    const base = baseOf(path)
    const dot = !dir && base.lastIndexOf('.') > 0 ? base.lastIndexOf('.') : base.length
    const taken = new Set(tree[at]?.entries.map((one) => one.name))
    let name = ''
    for (let n = 1; !name || taken.has(name); n++)
      name = `${base.slice(0, dot)} copy${n > 1 ? ` ${n}` : ''}${base.slice(dot)}`
    const done = await copyEntry(path, join(at, name), root ?? '')
    if (!done.ok) return say('Couldn’t duplicate it.')
    await settle([at], () => {
      setSelected(join(at, name))
      setFresh(join(at, name))
    })
  }

  const trash = async (path: string) => {
    if (!(await trashEntry(path))) return say(`Couldn’t move it to the ${TRASH}.`)
    if (file && inside(file.path, path)) {
      viewer.current?.drop()
      back()
    }
    forgetFileDraftsIn(path)
    await settle([parentOf(path)], () => {
      setOpenDirs((all) => all.filter((one) => !inside(one, path)))
      setSelected(null)
    })
    say(`“${baseOf(path)}” is in the ${TRASH}.`)
  }

  const isDirPath = (path: string) =>
    path === root || !!tree[parentOf(path)]?.entries.find((one) => one.name === baseOf(path))?.dir

  const menuChoices = (path: string, dir: boolean): Choice[] => {
    const top = path === root
    const all: (Choice | false)[] = [
      !dir && { id: 'open', label: 'Open', icon: <FileIcon />, end: TARGET_KEYS.files },
      editor !== undefined &&
        (top || inEditor({ path, dir })) && {
          id: 'editor',
          label: `Open in ${editor.name}`,
          icon: <EditorIcon editor={editor} />,
        },
      opensInBrowser({ path, dir }) && {
        id: 'browser',
        label: 'Open in Browser',
        icon: <BrowserIcon />,
        end: TARGET_KEYS.browser,
      },
      dir && { id: 'new-file', label: 'New file', icon: <NewFileIcon /> },
      dir && { id: 'new-folder', label: 'New folder', icon: <NewProjectIcon /> },
      !top && { id: 'rename', label: 'Rename', icon: <PencilIcon />, end: 'F2' },
      !top && { id: 'duplicate', label: 'Duplicate', icon: <DuplicateIcon />, end: `${MOD}D` },
      { id: 'copy-path', label: 'Copy path', icon: <PathIcon /> },
      !top && { id: 'copy-relative', label: 'Copy relative path', icon: <RelativePathIcon /> },
      {
        id: 'reveal',
        label: REVEAL,
        icon: <FolderOpenIcon />,
        ...(top ? {} : { end: TARGET_KEYS.reveal }),
      },
      // Only what the desktop will open (never a folder: on macOS an app is a folder).
      opensWithApp({ path, dir }) && {
        id: 'system',
        label: 'Open with default app',
        icon: <ExternalIcon />,
        end: TARGET_KEYS.system,
      },
    ]
    return all.filter((one): one is Choice => !!one)
  }

  const pick = (id: string) => {
    if (!menu || !root) return
    const { path, dir } = menu
    if (id === 'open') void show(path)
    else if (id === 'new-file') void startNew(false, path)
    else if (id === 'new-folder') void startNew(true, path)
    else if (id === 'rename') startRename(path)
    else if (id === 'duplicate') void duplicate(path, dir)
    else if (id === 'copy-path') void copyPath(path, say)
    else if (id === 'copy-relative') void copyPath(path.slice(root.length + 1), say)
    else if (id === 'reveal') revealEntry(path)
    else if (id === 'editor') void openInEditor({ root, ...(path === root ? {} : { file: path }) })
    else if (id === 'browser' || id === 'system') openOther(path, dir, id)
  }

  /** The chat folder's file, the way the links open it (features/links/open.ts). */
  const asFile = (path: string, dir: boolean): OpenFile | null =>
    root && inside(path, root) && path !== root ? { root, path: relativeTo(path, root), dir } : null

  const openOther = (path: string, dir: boolean, target: OpenTarget) => {
    const named = asFile(path, dir)
    if (!named || (dir && target === 'system'))
      return target === 'system' || target === 'reveal' ? revealEntry(path) : undefined
    void openFile(named, target).then((opened) => {
      // The desktop opens only what people open to look at; the rest it shows in its folder.
      if (opened === 'shown') say('Shown in its folder: this kind of file does not open from here.')
      else if (opened) say('Couldn’t open it.')
    })
  }

  const openMenu = (
    e: { clientX: number; clientY: number; currentTarget: HTMLElement },
    path: string,
  ) => {
    menuAnchor.current = e.currentTarget
    setSelected(path === root ? null : path)
    setMenu({ path, dir: isDirPath(path), point: { x: e.clientX, y: e.clientY } })
  }

  const visibleRows = () =>
    [...(treeEl.current?.querySelectorAll<HTMLElement>('.yl-tree__row[data-path]') ?? [])].filter(
      (row) => !row.closest('.yl-acc:not([data-open])'),
    )

  const startRename = (path: string) => {
    const row = rowOf(path)
    setEditing({ kind: 'rename', path, was: row && getComputedStyle(row).backgroundColor })
  }

  const focusRow = (path: string) =>
    requestAnimationFrame(() =>
      visibleRows()
        .find((row) => row.dataset.path === path)
        ?.focus(),
    )

  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.yl-tree__row[data-path]')
    if (!row || editing) return
    const path = row.dataset.path!
    const dir = row.dataset.dir !== undefined
    const mod = e.metaKey || e.ctrlKey
    if (e.key === 'F2' || (MAC && e.key === 'Enter' && e.altKey)) {
      e.preventDefault()
      startRename(path)
    } else if ((mod && e.key === 'Backspace') || e.key === 'Delete') {
      e.preventDefault()
      void trash(path)
    } else if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault()
      void duplicate(path, dir)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const rows = visibleRows()
      const next = rows[rows.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)]
      next?.focus()
    } else if (e.key === 'ArrowRight' && dir) {
      e.preventDefault()
      if (!openDirs.includes(path)) void openDir(path)
      else visibleRows()[visibleRows().indexOf(row) + 1]?.focus()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (dir && openDirs.includes(path)) void toggle(path)
      else if (parentOf(path) !== root) focusRow(parentOf(path))
    }
  }

  const dragTo = (into: string) => ({
    onDragOver: (e: DragEvent) => {
      const from = dragging.current
      if (!from || !e.dataTransfer.types.includes(DRAG_TYPE) || !canDrop(from, into)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      if (drop !== into) setDrop(into)
      if (into !== root && !openDirs.includes(into) && hoverOpen.current?.dir !== into) {
        if (hoverOpen.current) clearTimeout(hoverOpen.current.timer)
        hoverOpen.current = {
          dir: into,
          timer: window.setTimeout(() => void openDir(into), OPEN_ON_HOVER_MS),
        }
      }
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
      setDrop((now) => (now === into ? null : now))
      if (hoverOpen.current?.dir === into) {
        clearTimeout(hoverOpen.current.timer)
        hoverOpen.current = null
      }
    },
    onDrop: (e: DragEvent) => {
      const from = dragging.current
      if (!from || !e.dataTransfer.types.includes(DRAG_TYPE)) return
      e.preventDefault()
      e.stopPropagation()
      setDrop(null)
      void move(from, into)
    },
  })

  const dragFrom = (path: string) => ({
    draggable: !editing,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.setData(DRAG_TYPE, path)
      e.dataTransfer.setData('text/plain', path)
      e.dataTransfer.effectAllowed = 'move'
      dragging.current = path
    },
    onDragEnd: () => {
      dragging.current = null
      setDrop(null)
      if (hoverOpen.current) clearTimeout(hoverOpen.current.timer)
      hoverOpen.current = null
    },
  })

  const newField = (dir: string, depth: number, instead: boolean) =>
    editing?.kind === 'new' &&
    editing.dir === dir && (
      <NameField
        key="new"
        depth={depth}
        icon={
          <span className="yl-tree__kind" key={editing.folder ? 'folder' : 'file'}>
            {iconOf('', editing.folder)}
          </span>
        }
        initial=""
        isNew
        instead={instead}
        press={editing.press}
        placeholder={editing.folder ? 'Folder name' : 'File name'}
        label={editing.folder ? 'New folder name' : 'New file name'}
        onDone={(name) => create(dir, name, editing.folder)}
        onCancel={() => letNewGo(editing)}
      />
    )

  const level = (dir: string, depth: number) => {
    const listing = tree[dir]
    if (!listing) return null
    if (listing.error && dir === root)
      return (
        <Empty
          flip="empty"
          title="Can’t read this folder"
          detail="It may have moved, or you may not have access to it."
          action={{
            label: 'Try again',
            icon: <RefreshIcon />,
            onClick: () => setSpins((n) => n + 1),
          }}
        />
      )
    const note = (says: string) => (
      <p className="yl-tree__note" data-flip={`note:${dir}`}>
        {says}
      </p>
    )
    if (listing.error) return note('Can’t read this folder.')
    const none = !listing.entries.length
    const field = newField(dir, depth, none && dir !== root)
    // The field keeps its place in here whatever comes to stand under it: it is the same field.
    if (none)
      return (
        <>
          {field}
          {!field && dir !== root && note('Empty')}
          {!field && dir === root && (
            <Empty
              flip="empty"
              title="No files yet"
              detail="What you or the agent make in this folder shows up here."
              action={{
                label: 'New file',
                icon: <FilePlusIcon />,
                onClick: () => void startNew(false),
              }}
            />
          )}
        </>
      )
    const all = more.includes(dir) ? listing.entries : listing.entries.slice(0, FIRST_ENTRIES)
    return (
      <>
        {field}
        {all.map((entry) => {
          const path = join(dir, entry.name)
          const indent = { '--depth': depth } as CSSProperties
          const renaming = editing?.kind === 'rename' && editing.path === path
          const icon = entry.dir ? (
            <span className="yl-row__icon yl-tree__icon">
              <FolderIcon size={14} className="yl-tree__folder" />
              <ChevronIcon size={14} className="yl-row__chevron" />
            </span>
          ) : (
            <span className="yl-row__icon">{iconOf(entry.name, false)}</span>
          )
          const row = renaming ? (
            <NameField
              depth={depth}
              icon={iconOf(entry.name, entry.dir)}
              initial={entry.name}
              label={`Rename ${entry.name}`}
              selectStem={!entry.dir}
              was={editing.was}
              onDone={(name) => rename(path, name)}
              onCancel={() => {
                const card = treeEl.current?.querySelector<HTMLElement>('.yl-tree__card')
                letGo.current = { path, cover: coverOf(card) }
                setEditing(null)
                focusRow(path)
              }}
            />
          ) : (
            <button
              className="yl-row yl-tree__row"
              data-path={path}
              data-dir={entry.dir || undefined}
              data-ignored={entry.ignored || undefined}
              data-current={(!entry.dir && file?.path === path) || undefined}
              data-selected={selected === path || undefined}
              data-fresh={fresh === path || undefined}
              data-flip={path}
              aria-expanded={entry.dir ? openDirs.includes(path) : undefined}
              style={indent}
              onClick={(e) => {
                setSelected(path)
                // Ctrl, Shift or both open it elsewhere, as a file named in a chat does.
                const target = targetOf(e)
                if (target !== 'files') return openOther(path, entry.dir, target)
                void (entry.dir ? toggle(path) : show(path))
              }}
              onFocus={() => setSelected(path)}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openMenu(e, path)
              }}
              {...dragFrom(path)}
              {...(entry.dir ? {} : dragTo(dir))}
            >
              {icon}
              <span className="yl-tree__name">{entry.name}</span>
              {(() => {
                const status = !entry.dir ? changes?.files.get(changeKey(path))?.status : undefined
                if (status)
                  return (
                    <span className="yl-tree__mark" data-status={status} title={WORD[status]}>
                      {LETTER[status]}
                    </span>
                  )
                return entry.dir && changes?.dirs.has(changeKey(path)) ? (
                  <span className="yl-tree__dot" title="Holds changes" />
                ) : null
              })()}
            </button>
          )
          if (!entry.dir) return <div key={entry.name}>{row}</div>
          const isOpen = openDirs.includes(path)
          return (
            <div
              key={entry.name}
              className="yl-tree__dir"
              data-drop={drop === path || undefined}
              {...dragTo(path)}
            >
              {row}
              <div className="yl-acc" data-open={isOpen || undefined}>
                <div className="yl-acc__inner yl-tree__kids" style={indent}>
                  <span className="yl-tree__line" data-flip={`line:${path}`} aria-hidden />
                  {(isOpen || tree[path]) && level(path, depth + 1)}
                </div>
              </div>
            </div>
          )
        })}
        {all.length < listing.entries.length && (
          <button
            className="yl-more"
            data-flip={`more:${dir}`}
            style={{ '--depth': depth } as CSSProperties}
            onClick={() => setMore((open) => [...open, dir])}
          >
            Show {(listing.entries.length - all.length).toLocaleString('en-US')} more
          </button>
        )}
      </>
    )
  }

  /** The two buttons turn the field that is there into the other kind: it keeps the caret. */
  const keepField = (e: { preventDefault(): void }) => {
    if (editing) e.preventDefault()
  }

  const trashAction: Action[] =
    menu && menu.path !== root
      ? [
          {
            id: 'trash',
            label: `Move to ${TRASH}`,
            icon: <TrashIcon />,
            end: TRASH_KEYS,
            onSelect: () => void trash(menu.path),
          },
        ]
      : []

  return (
    <>
      <PaneHead title="Files" detail={root ? <FittedPath path={folder.display} /> : undefined}>
        {/* With the tree up its filter finds files by name; the keys work in both. */}
        <ToolFold shown={!!root && viewing}>
          <Tool
            label="Go to file"
            keys={`${MOD}P`}
            pressed={quick === 'open'}
            className="f-files-goto"
            onClick={openQuick}
          >
            <SearchIcon />
          </Tool>
        </ToolFold>
        <ToolFold shown={!!root && !viewing}>
          <Tool label="New file" onMouseDown={keepField} onClick={() => void startNew(false)}>
            <FilePlusIcon />
          </Tool>
          <Tool label="New folder" onMouseDown={keepField} onClick={() => void startNew(true)}>
            <FolderPlusIcon />
          </Tool>
          <ToolFold shown={openDirs.length > 0}>
            <Tool label="Collapse all" onClick={() => setOpenDirs([])}>
              <CollapseIcon />
            </Tool>
          </ToolFold>
        </ToolFold>
        <ToolFold shown={!!root}>
          <Tool
            label="Refresh"
            disabled={!root}
            onClick={() => {
              setSpins((n) => n + 1)
              if (viewing) viewer.current?.refresh()
            }}
          >
            <span className="yl-spin" key={spins} data-run={spins > 0 || undefined}>
              <RefreshIcon />
            </span>
          </Tool>
        </ToolFold>
      </PaneHead>
      <div className="yl-pane__body yl-fs" data-viewing={viewing || undefined}>
        <div
          ref={treeBox}
          className="yl-files__tree"
          onContextMenu={(e) => {
            if (!root) return
            e.preventDefault()
            openMenu(e, root)
          }}
        >
          {!root ? (
            <NoFolder what="files" />
          ) : !tree[root] ? (
            <Skeleton rows={8} />
          ) : (
            <>
              <FilterField
                value={filter}
                onChange={(text) => {
                  setFilter(text)
                  if (text && root) readFiles(root)
                }}
              >
                {!!changes?.files.size && (
                  <button
                    type="button"
                    className="yl-filter__changed"
                    aria-pressed={onlyChanged}
                    onClick={() => setOnlyChanged((on) => !on)}
                  >
                    Changed
                    <span>{changes.files.size.toLocaleString('en-US')}</span>
                  </button>
                )}
              </FilterField>
              {onlyChanged && changes?.files.size ? (
                <ChangedFiles
                  root={root}
                  typed={filter}
                  changes={changes}
                  onOpen={(path, relative) => {
                    if (relative !== null) goTo(relative)
                    else void show(path)
                  }}
                />
              ) : filter.trim() ? (
                <Filtered
                  root={root}
                  typed={filter}
                  changes={changes}
                  onOpen={(relative) => {
                    goTo(relative)
                  }}
                />
              ) : (
                <div
                  ref={treeEl}
                  className="yl-tree"
                  data-drop={drop === root || undefined}
                  onKeyDown={onTreeKey}
                  {...dragTo(root)}
                >
                  {level(root, 0)}
                </div>
              )}
            </>
          )}
        </div>
        <div className="yl-files__foot" aria-hidden />
        {notice && (
          <p className="yl-files__notice" key={notice.at} role="status">
            {notice.text}
          </p>
        )}
        {file && (
          <div className="yl-files__view" inert={!viewing}>
            <Viewer
              ref={viewer}
              key={file.key}
              root={root ?? ''}
              path={file.path}
              view={file.view}
              unsaved={file.unsaved}
              place={file.place}
              autoFocus={!!file.focus}
              active={active && viewing}
              onBack={back}
              onFolder={toFolder}
              onRetry={() => void show(file.path)}
            />
          </div>
        )}
        {root && quick && (
          <QuickOpen
            root={root}
            closing={quick === 'closing'}
            onPick={goTo}
            onClose={() => closeQuick()}
          />
        )}
      </div>
      <ChoiceMenu
        open={!!menu}
        fromKeys={false}
        anchor={menuAnchor}
        point={menu?.point ?? null}
        label={menu ? baseOf(menu.path) : 'File'}
        width={WINDOWS ? 300 : 260}
        choices={menu ? menuChoices(menu.path, menu.dir) : []}
        value=""
        actions={trashAction}
        onPick={pick}
        onClose={() => setMenu(null)}
      />
    </>
  )
}

function NameField({
  depth,
  icon,
  initial,
  label,
  placeholder,
  isNew: isNewIn,
  selectStem: selectStemIn,
  was,
  instead = false,
  press = 0,
  onDone,
  onCancel,
}: {
  depth: number
  icon: ReactNode
  initial: string
  label: string
  placeholder?: string
  was?: string | undefined
  isNew?: boolean
  /** It stands where a line of the same height stood, so its room is there already. */
  instead?: boolean
  /** Asked for again while it stands there: it has the caret again. */
  press?: number
  selectStem?: boolean
  onDone: (name: string) => Promise<string | null>
  onCancel: () => void
}) {
  const isNew = isNewIn ?? false
  const selectStem = selectStemIn ?? false
  const [value, setValue] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const busy = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLSpanElement>(null)

  /** Given up: nothing it still hears makes the file any more. */
  const over = useRef(false)
  const closing = useRef(0)
  const letGo = useRef(onCancel)
  useEffect(() => {
    letGo.current = onCancel
  })
  useEffect(() => () => window.clearTimeout(closing.current), [])
  const cancel = () => {
    if (over.current) return
    over.current = true
    if (!isNew || reducedMotion()) return onCancel()
    setLeaving(true)
    closing.current = window.setTimeout(() => letGo.current(), FIELD_CLOSE_MS)
  }
  const pressed = useRef(press)
  useEffect(() => {
    if (pressed.current === press) return
    pressed.current = press
    window.clearTimeout(closing.current)
    over.current = false
    setLeaving(false)
    input.current?.focus({ preventScroll: true })
  }, [press])

  /** A press elsewhere takes the caret as the button goes down: the rows under an empty field stay
      where they are until it is up again, or it would come up over another one. */
  const down = useRef(false)
  useEffect(() => {
    const onDown = () => (down.current = true)
    const onUp = () => (down.current = false)
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [])
  const onBlur = () => {
    // Another window, or another app: it is still there when they come back.
    if (error || !document.hasFocus()) return
    if (value.trim() || !down.current) return void finish()
    window.addEventListener('click', () => cancel(), { once: true })
  }

  useLayoutEffect(() => {
    const box = card.current
    if (!box) return
    const { scale } = measureCover(box)
    if (reducedMotion()) return
    const delay = isNew ? 50 : 0
    box.animate([{ scale }, { scale: '1' }], { ...CARD_IN, delay })
    box.animate([{ opacity: 0 }, { opacity: 1 }], { ...CARD_FADE_IN, delay })
  }, [])

  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.scrollIntoView({ block: 'nearest' })
    const dot = selectStem ? initial.lastIndexOf('.') : -1
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [])

  const finish = async () => {
    if (busy.current || over.current) return
    const name = value.trim()
    if (!name || name === initial) return cancel()
    busy.current = true
    const problem = await onDone(name)
    busy.current = false
    if (problem) {
      setError(problem)
      input.current?.focus()
    }
  }

  return (
    <div
      className="yl-tree__editing"
      data-new={isNew || undefined}
      data-over={instead || undefined}
      data-leaving={leaving || undefined}
      style={{ '--depth': depth, '--was': was } as CSSProperties}
    >
      <div className="yl-row yl-tree__row" data-error={error ? true : undefined}>
        <span ref={card} className="yl-tree__card" aria-hidden />
        <span className="yl-row__icon">{icon}</span>
        <input
          ref={input}
          className="yl-tree__input"
          value={value}
          placeholder={placeholder}
          aria-label={label}
          aria-invalid={!!error}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              void finish()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
          onBlur={onBlur}
        />
      </div>
      <Fold>{error && <p className="yl-tree__error">{error}</p>}</Fold>
    </div>
  )
}

type ViewerHandle = {
  leave(then: () => void): void
  edited(): boolean
  /** What was typed and not saved is let go. */
  drop(): void
  focus(): void
  /** Looks at the file on the disk again. */
  refresh(): void
}

function Viewer({
  ref,
  root,
  path,
  view,
  unsaved,
  place,
  autoFocus,
  active,
  onBack,
  onFolder,
  onRetry,
}: {
  ref: Ref<ViewerHandle>
  root: string
  path: string
  view: FileView | null
  unsaved?: { text: string; mtime?: number } | undefined
  place?: { line: number; col?: number } | undefined
  autoFocus: boolean
  active: boolean
  onBack: () => void
  /** A folder of the breadcrumb, clicked: the tree, at that folder. */
  onFolder: (dir: string) => void
  /** The file couldn't be read: read it again. */
  onRetry: () => void
}) {
  const relative = relativeTo(path, root)
  const at = relative.lastIndexOf('/')
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const imageMenu = useImageMenu()
  const editor = useRef<EditorHandle>(null)
  const [dirty, setDirty] = useState(false)
  const [state, setState] = useState<
    'saving' | 'leaving' | 'changed' | 'letters' | 'failed' | null
  >(null)
  const [why, setWhy] = useState('')
  const mtime = useRef<number | undefined>(undefined)
  /** What the file is written in, where that isn't UTF-8: a save keeps to it. */
  const [encoding, setEncoding] = useState<FileView['encoding']>()
  const encodingNow = useRef(encoding)
  const dirtyNow = useRef(false)
  const then = useRef<() => void>(onBack)
  const text = view?.kind === 'text'
  const editable = text && !view.truncated

  /** The file as it was just read or written: what the next save goes by. */
  const onDisk = (now: Pick<FileView, 'mtime' | 'encoding'>) => {
    mtime.current = now.mtime
    encodingNow.current = now.encoding
    setEncoding(now.encoding)
  }

  useEffect(() => {
    if (!view) return
    onDisk(unsaved ? { mtime: unsaved.mtime, encoding: view.encoding } : view)
    if (unsaved && view.mtime !== undefined && view.mtime !== unsaved.mtime) setState('changed')
  }, [view])

  useEffect(() => {
    const one = { path }
    viewed.add(one)
    return () => void viewed.delete(one)
  }, [path])

  useEffect(() => {
    dirtyNow.current = dirty
  }, [dirty])

  useEffect(() => {
    if (view?.kind !== 'image' || !view.data) return
    const made = URL.createObjectURL(new Blob([view.data as BlobPart], { type: view.mime }))
    setUrl(made)
    return () => URL.revokeObjectURL(made)
  }, [view])

  /** The save that runs, what it writes, and the one asked for meanwhile. */
  const writing = useRef<Promise<boolean> | null>(null)
  const wrote = useRef('')
  const waiting = useRef<Promise<boolean> | null>(null)
  /** Puts the file as it was just read into the editor, or asks when that would replace typing. */
  const show = (fresh: FileView) => {
    if (dirtyNow.current) {
      setState((now) => (now === null || now === 'failed' ? 'changed' : now))
      return false
    }
    editor.current?.load(fresh.text ?? '')
    onDisk(fresh)
    return true
  }

  const checking = useRef(false)
  /** Looks whether the file was written elsewhere (an agent, another program) and shows it as it
      is now; what is typed and not saved is never replaced without asking. */
  const check = async () => {
    if (checking.current || writing.current || state === 'changed') return
    checking.current = true
    const known = mtime.current
    const fresh = await readFile(path, root, known)
    checking.current = false
    if (fresh.unchanged || fresh.kind !== 'text' || fresh.truncated) return
    // Saved or read again meanwhile: that is the newer one.
    if (fresh.mtime === known || mtime.current !== known || writing.current) return
    show(fresh)
  }
  const checkNow = useRef(check)
  useEffect(() => {
    checkNow.current = check
  })
  // The chat beside it works on the same files, in the same window: no focus tells of that.
  useEffect(() => {
    if (!active || !editable) return
    const look = () => void checkNow.current()
    const timer = window.setInterval(() => {
      if (!document.hidden) look()
    }, CHECK_MS)
    window.addEventListener('focus', look)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', look)
    }
  }, [active, editable, path])

  /** One save at a time: the next one goes by the time the first gives the file, or it would take
      our own write for somebody else's. */
  const save = (force = false, utf8 = false): Promise<boolean> => {
    if (writing.current) {
      waiting.current ??= writing.current.then((ok) => {
        waiting.current = null
        return ok && (editor.current?.text() === wrote.current || save())
      })
      return waiting.current
    }
    const run = write(force, utf8).finally(() => {
      writing.current = null
    })
    writing.current = run
    return run
  }

  const write = async (force: boolean, utf8: boolean) => {
    const handle = editor.current
    if (!handle || !editable) return false
    const now = handle.text()
    wrote.current = now
    const written = utf8 ? undefined : encodingNow.current
    // A write that is cut off (a crash, a full disk) can leave half a file: the text stays kept.
    handle.keep()
    setState('saving')
    const done = await writeFile(path, now, force ? undefined : mtime.current, written, root)
    if (done.ok) {
      onDisk({ mtime: done.mtime, encoding: written })
      savedFileDraft(path, now, done.mtime)
      handle.saved(now)
      setState(null)
      return true
    }
    if (done.error === 'changed' || done.error === 'letters') setState(done.error)
    else {
      setWhy(unsavedWords(done.error))
      setState('failed')
    }
    return false
  }

  const reload = async () => {
    const fresh = await readFile(path, root)
    // Nothing to edit here any more (it has grown past the limit, or isn't text now): it opens
    // again as that. In the editor, the next save would leave only the part that was read.
    if (fresh.truncated || (fresh.kind !== 'text' && fresh.kind !== 'missing')) {
      // Closed meanwhile: there is nothing to open again.
      if (!editor.current) return
      drop()
      return onRetry()
    }
    if (fresh.kind === 'text') {
      editor.current?.load(fresh.text ?? '')
      onDisk(fresh)
    }
    setState(null)
  }

  const agent: EditorAgent = {
    root,
    save: () => save(),
    reload: async () => {
      const fresh = await readFile(path, root)
      if (fresh.kind !== 'text' || fresh.truncated) return null
      return { text: fresh.text ?? '', shown: show(fresh) }
    },
    restore: async (before, left) => {
      if (dirtyNow.current || editor.current?.text() !== left) return 'changed'
      const done = await writeFile(path, before, mtime.current, encodingNow.current, root)
      if (!done.ok) return done.error === 'changed' ? 'changed' : 'failed'
      onDisk({ mtime: done.mtime, encoding: encodingNow.current })
      editor.current?.load(before)
      return 'done'
    },
  }

  /** This file another way (features/links/open.ts); the desktop decides what may open. */
  const openElsewhere = (target: OpenTarget) => void openFile({ root, path: relative }, target)

  /** Where a file without text can be looked at: here in the Browser (a PDF), in its own app, or
      at least in its folder. */
  const elsewhere = () => {
    const file = { path: relative }
    if (opensInBrowser(file))
      return {
        label: 'Open in Browser',
        icon: <BrowserIcon />,
        onClick: () => openElsewhere('browser'),
      }
    if (opensWithApp(file))
      return {
        label: 'Open with default app',
        icon: <ExternalIcon />,
        onClick: () => openElsewhere('system'),
      }
    return { label: REVEAL, icon: <FolderOpenIcon />, onClick: () => openElsewhere('reveal') }
  }

  const head = useRef<HTMLDivElement>(null)
  const leave = (next: () => void = onBack) => {
    then.current = next
    if (!dirty) return next()
    setState('leaving')
    const page = head.current?.closest<HTMLElement>('.yl-files__view')
    if (page && !reducedMotion())
      page.animate(SHAKE, { duration: SHAKE_MS, easing: 'ease-out', composite: 'add' })
  }

  /** The question is taken back: nothing closes, and the text stays as it is. */
  const stay = () => setState((now) => (now === 'leaving' ? null : now))
  useEffect(() => {
    if (state !== 'leaving' || !active) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      const panel = head.current?.closest('.yl-panel, .yl-files__view')
      const focus = document.activeElement
      if (focus && focus !== document.body && !panel?.contains(focus)) return
      e.preventDefault()
      e.stopPropagation()
      stay()
      editor.current?.focus()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [state, active])

  const drop = () => {
    editor.current?.drop()
    forgetFileDraft(path)
  }

  useImperativeHandle(ref, () => ({
    leave,
    edited: () => dirty,
    drop,
    focus: () => editor.current?.focus(),
    refresh: () => (editable ? void check() : onRetry()),
  }))

  const lines = text ? (view.text ?? '').replace(/\n$/, '').split('\n').length : 0

  return (
    <>
      <div ref={head} className="yl-view__head">
        <button className="nd-top__icon yl-tool" aria-label="Back to files" onClick={() => leave()}>
          <ArrowIcon />
        </button>
        {/* Where the file is, as a calm breadcrumb of the folders inside the chat's folder. */}
        <span className="yl-view__crumbs">
          {at > 0 &&
            relative
              .slice(0, at)
              .split('/')
              .map((part, n, parts) => (
                <span key={n} className="yl-view__crumb">
                  <button
                    className="yl-view__folder"
                    title={parts.slice(0, n + 1).join('/')}
                    onClick={() =>
                      leave(() => onFolder(join(root, parts.slice(0, n + 1).join('/'))))
                    }
                  >
                    {part}
                  </button>
                  <span className="yl-view__sep" aria-hidden>
                    /
                  </span>
                </span>
              ))}
          <span className="yl-view__name" title={relative}>
            {relative.slice(at + 1)}
          </span>
        </span>
        <span
          className="yl-view__dot"
          data-shown={dirty || undefined}
          role={dirty ? 'img' : undefined}
          aria-label={dirty ? 'Edited' : undefined}
          aria-hidden={!dirty || undefined}
        />
        <span className="yl-view__gap" />
        {state === 'leaving' ? (
          <span className="yl-view__question" role="alert">
            Save changes?
            <button
              className="yl-view__action"
              onClick={() => {
                setState(null)
                drop()
                then.current()
              }}
            >
              Discard
            </button>
            <button
              className="yl-view__action"
              data-ink
              onClick={() => void save().then((ok) => ok && then.current())}
            >
              Save
            </button>
          </span>
        ) : state === 'changed' ? (
          <span className="yl-view__question" role="alert">
            Changed on disk
            <button className="yl-view__action" onClick={() => void reload()}>
              Reload
            </button>
            <button className="yl-view__action" data-ink onClick={() => void save(true)}>
              Overwrite
            </button>
          </span>
        ) : state === 'letters' ? (
          <span className="yl-view__question" role="alert">
            Some letters don’t fit
            <button className="yl-view__action" data-ink onClick={() => void save(false, true)}>
              Save as UTF-8
            </button>
          </span>
        ) : (
          <>
            {state === 'failed' ? (
              <span className="yl-view__size yl-view__failed" role="alert" title={why}>
                {why}
              </span>
            ) : (
              view &&
              view.kind !== 'missing' && (
                <span
                  className="yl-view__size"
                  data-text={text || undefined}
                  data-hidden={dirty || undefined}
                >
                  {size && `${size.w} × ${size.h} · `}
                  {text
                    ? `${lines.toLocaleString('en-US')} ${lines === 1 ? 'line' : 'lines'} · `
                    : ''}
                  {bytes(view.size)}
                </span>
              )
            )}
            {opensInBrowser({ path: relative }) && (
              <Tool
                label="Open in Browser"
                keys={TARGET_KEYS.browser}
                onClick={() => openElsewhere('browser')}
              >
                <BrowserIcon />
              </Tool>
            )}
            {editable && (
              <Tool
                label="Ask an agent to edit"
                keys={`${MOD}K`}
                onClick={() => editor.current?.ask()}
              >
                <SideChatIcon />
              </Tool>
            )}
            {editable && (
              <span className="yl-view__save" data-shown={dirty || undefined} inert={!dirty}>
                <button
                  className="yl-view__action"
                  data-ink
                  disabled={state === 'saving'}
                  onClick={() => void save()}
                >
                  Save
                </button>
              </span>
            )}
          </>
        )}
      </div>
      <div className="yl-view__body" data-editor={text || undefined}>
        {!view ? (
          <Skeleton rows={10} />
        ) : text ? (
          <>
            <Suspense fallback={<PlainText text={view.text ?? ''} />}>
              <CodeEditor
                ref={editor}
                path={path}
                text={view.text ?? ''}
                readOnly={!editable}
                encoding={encoding}
                place={place}
                autoFocus={autoFocus}
                onDirty={(now) => {
                  setDirty(now)
                  stay()
                }}
                onSave={() => void save()}
                draft={unsaved?.text}
                onKeep={(text) =>
                  text === null ? forgetFileDraft(path) : keepFileDraft(path, text, mtime.current)
                }
                {...(editable && host.available ? { agent } : {})}
              />
            </Suspense>
            {view.truncated && (
              <p className="yl-view__note">
                Too long to edit here: these are its first {bytes(view.text?.length ?? 0)}.{' '}
                <button className="yl-view__more" onClick={() => openElsewhere('reveal')}>
                  {REVEAL}
                </button>
              </p>
            )}
          </>
        ) : view.kind === 'image' ? (
          <div className="yl-view__image">
            {url && (
              <img
                src={url}
                alt={relative}
                draggable={false}
                {...imageMenu.menuOn(url)}
                onLoad={(e) =>
                  setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                }
              />
            )}
            {imageMenu.menu}
          </div>
        ) : (
          <Empty
            title={
              view.kind === 'binary' ? 'This file can’t be shown here' : 'Can’t read this file'
            }
            detail={view.kind === 'binary' ? undefined : UNREAD[view.why ?? 'gone']}
            {...(view.kind === 'binary'
              ? { action: elsewhere() }
              : view.why
                ? { action: { label: 'Try again', icon: <RefreshIcon />, onClick: onRetry } }
                : {})}
          />
        )}
      </div>
    </>
  )
}

function PlainText({ text }: { text: string }) {
  const lines = text.replace(/\n$/, '').split('\n')
  return (
    <div className="yl-code">
      <pre className="yl-code__n" aria-hidden>
        {lines.map((_, i) => i + 1).join('\n')}
      </pre>
      <pre className="yl-code__text">{lines.join('\n')}</pre>
    </div>
  )
}

/** The field over the tree that narrows it to the files whose path matches what's typed. */
function FilterField({
  value,
  onChange,
  children,
}: {
  value: string
  onChange: (text: string) => void
  children?: ReactNode
}) {
  return (
    <div className="yl-filter__bar">
      <label className="yl-filter">
        <SearchIcon size={14} />
        <input
          value={value}
          placeholder="Filter files"
          aria-label="Filter files"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && value && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.stopPropagation()
              onChange('')
            }
          }}
        />
      </label>
      {children}
    </div>
  )
}

/** What git says changed in the folder, by path (changeKey). */
type FolderChanges = {
  /** The repository's own top folder, which `Change.file` is written from. */
  top: string
  files: Map<string, Change>
  /** The folders that hold changes: whether one of them is this chat's. */
  dirs: Map<string, boolean>
  /** The files this chat changed. */
  mine: Set<string>
}

/** How a row says it changed: 'mine' by the chat that is up, 'other' by somebody else while that
    chat has changes of its own. */
function markOf(changes: FolderChanges | null, key: string, dir: boolean | undefined) {
  if (!changes || !(dir ? changes.dirs : changes.files).has(key)) return undefined
  const mine = dir ? changes.dirs.get(key) : changes.mine.has(key)
  return mine || changes.mine.size === 0 ? 'mine' : 'other'
}

/** Only what changed, without the folders between: this chat's files first, the rest under them. */
function ChangedFiles({
  root,
  typed,
  changes,
  onOpen,
}: {
  root: string
  typed: string
  changes: FolderChanges
  /** `relative`: from the panel's folder, null for a file of the repository outside it. */
  onOpen: (path: string, relative: string | null) => void
}) {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  const here = `${changeKey(root)}/`
  const found = [...changes.files]
    .filter(([, change]) => words.every((word) => change.file.toLowerCase().includes(word)))
    .map(([key, change]) => {
      // git names its top folder with / on Windows too, and the panel's folder can be one inside it.
      const full = `${changes.top}/${change.file}`.replace(/[\\/]+/g, '/')
      const relative = key.startsWith(here) ? full.slice(here.length) : null
      const path =
        relative !== null ? joinPath(root, relative) : WINDOWS ? full.replaceAll('/', '\\') : full
      return { key, change, path, relative }
    })
  const groups = [
    { label: 'This chat', files: found.filter((one) => changes.mine.has(one.key)) },
    { label: 'Other changes', files: found.filter((one) => !changes.mine.has(one.key)) },
  ].filter((group) => group.files.length > 0)
  if (!groups.length) return <p className="yl-tree__note yl-filter__none">No file matches.</p>
  return (
    <div className="yl-tree yl-filter__list">
      {groups.map(({ label, files }) => (
        <section key={label} aria-label={label}>
          {changes.mine.size > 0 && (
            <h3 className="yl-filter__group">
              {label}
              <span>{files.length}</span>
            </h3>
          )}
          {files.map(({ key, change, path, relative }) => (
            <FileRow
              key={key}
              path={relative ?? change.file}
              mark={markOf(changes, key, false)}
              change={change}
              onOpen={() => onOpen(path, relative)}
            />
          ))}
        </section>
      ))}
    </div>
  )
}

/** A file outside its tree: its name, the folder it is in, what changed in it. */
function FileRow({
  path,
  marks,
  mark,
  change,
  onOpen,
}: {
  path: string
  marks?: Parameters<typeof Marked>[0]['marks'] | undefined
  mark: string | undefined
  change: Change | undefined
  onOpen: () => void
}) {
  const nameAt = path.lastIndexOf('/') + 1
  return (
    <button className="yl-row yl-tree__row" data-changed={mark} title={path} onClick={onOpen}>
      <span className="yl-row__icon">
        {PICTURE.test(path) ? <PhotoIcon size={14} /> : <FileIcon size={14} />}
      </span>
      <span className={`yl-tree__name${nameAt > 0 ? ' yl-filter__name' : ''}`}>
        <Marked text={path.slice(nameAt)} from={nameAt} marks={marks ?? []} />
      </span>
      {nameAt > 0 && (
        <span className="yl-filter__dir">
          <Marked text={path.slice(0, nameAt - 1)} from={0} marks={marks ?? []} />
        </span>
      )}
      <Changed change={change} />
    </button>
  )
}

/** What changed in a file: its lines, or the letter git has for it where no line did. */
function Changed({ change }: { change: Change | undefined }) {
  if (!change) return null
  const { status, added, removed } = change
  return added || removed ? (
    <Counts file={change} />
  ) : (
    <span className="yl-tree__mark" data-status={status} title={WORD[status]}>
      {LETTER[status]}
    </span>
  )
}

/** The chat folder's files that match the filter, best first, with the matched letters marked. */
function Filtered({
  root,
  typed,
  changes,
  onOpen,
}: {
  root: string
  typed: string
  changes: FolderChanges | null
  onOpen: (relative: string) => void
}) {
  const files = useFiles(root)
  const cut = useFilesCut(root)
  if (!files) return <Skeleton rows={4} />
  const found = filesFor(files, root, typed)
  const only = 'Only the first 20,000 files are searched.'
  if (!found.length)
    return <p className="yl-tree__note yl-filter__none">No file matches.{cut ? ` ${only}` : ''}</p>
  return (
    <div className="yl-tree yl-filter__list" role="list">
      {found.map((one) => {
        const key = changeKey(`${root}/${one.path}`)
        return (
          <FileRow
            key={one.path}
            path={one.path}
            marks={one.marks}
            mark={markOf(changes, key, false)}
            change={changes?.files.get(key)}
            onOpen={() => onOpen(one.path)}
          />
        )
      })}
      {cut && <p className="yl-tree__note">{only}</p>}
    </div>
  )
}
