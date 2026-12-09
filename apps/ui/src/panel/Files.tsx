/**
 * Files: the project's folder as a tree, read by the host a folder at a time (fs.list) as
 * you open them; what git ignores is quieter. A folder's icon turns into a chevron under
 * the pointer, and it opens downwards in place (the accordion's glide), hung from a faint
 * guide line. Press a file and it slides in over the tree (which drifts back and fades, as
 * a page pushed on a stack); Back slides it away again.
 *
 * The tree is yours to change: New file and New folder (the header's, or a folder's menu)
 * put a name field in place, at the top of the folder; F2 or Rename turns a row's name into
 * one; drag a row onto a folder to move it there (a closed folder opens if you wait on
 * it); Duplicate, Copy path, Reveal in Finder, and Move to Trash (⌘⌫). Right-click a row,
 * or the empty space, for its menu. ↑ ↓ move between rows, → ← open and close folders.
 * A new name field opens out, pushing the rows down, and folds away if you leave it empty.
 * After any change the rows glide to their places (flip.ts), and a new or renamed entry
 * flies from where it was named to where it sorts, lit for a moment.
 *
 * A text file opens in the code editor (CodeEditor.tsx, loaded the first time): edit it,
 * ⌘S saves (refusing to write over a file that changed on disk since it was read, unless
 * you say so), ⌘K asks an agent about the lines selected. Images show on a checkerboard.
 */
import type { FileEntry } from '@yolren/contracts'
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
  readFile,
  renameEntry,
  revealEntry,
  trashEntry,
  writeFile,
  type FileView,
} from '../host'
import {
  ArrowIcon,
  CollapseIcon,
  DuplicateIcon,
  FileIcon,
  FilePlusIcon,
  FolderPlusIcon,
  NewFileIcon,
  PathIcon,
  PencilIcon,
  RefreshIcon,
  RelativePathIcon,
  SearchIcon,
  SideChatIcon,
  TrashIcon,
} from '../icons'
import { reducedMotion } from '../pages/motion'
import { ChevronIcon, FolderIcon, FolderOpenIcon, NewProjectIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { Skeleton } from './Changes'
import type { EditorAgent, EditorHandle } from './CodeEditor'
import { bytes, Empty, NoFolder, PaneHead, Tool, ToolFold, useFolder } from './parts'
import { noteOpened, preloadFiles, QuickOpen } from './QuickOpen'
import { baseName, dirName, hasSep, isInside, joinPath, relativeTo, splitPath } from '../paths'
import { REVEAL, TRASH, TRASH_KEYS, WINDOWS } from '../system'

const CodeEditor = lazy(() => import('./CodeEditor'))

/** Entries drawn in a folder before "Show N more". */
const FIRST_ENTRIES = 400
/** How long a file takes to slide in or out (panel.css: .yl-files). */
const PUSH_MS = 420
/** How long a dragged row waits over a closed folder before it opens. */
const OPEN_ON_HOVER_MS = 650
/** How long a note at the tree's foot stays. */
const NOTICE_MS = 3200
/** A row being dragged (only rows of this tree are taken). */
const DRAG_TYPE = 'application/x-yolren-path'
/** How long a new or renamed entry stays lit (panel.css: yl-fresh). */
const FRESH_MS = 1400
/** An empty new name field folding away (panel.css: yl-new-close). */
const FIELD_CLOSE_MS = 160
/** A new file opens once its row has landed in the tree (flip.ts's glide). */
const LANDED_MS = 320
/** Go to file lifting away before it's taken out (panel.css: yl-qo-out). */
const QUICK_CLOSE_MS = 150
/** Leaving with unsaved changes: the file's view shakes, side to side, settling. */
const SHAKE_MS = 440
const SHAKE: Keyframe[] = [0, -9, 8, -6, 4, -2, 0].map((x) => ({ translate: `${x}px 0` }))
/** The name field's card drawing in from its row's edges, and spreading back out to them as
    the field goes (the chat list's rename: desktop.css, .yl-crow__field). */
const CARD_IN = {
  duration: 280,
  easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
  fill: 'backwards',
} as const
const CARD_FADE_IN = { duration: 180, easing: 'ease', fill: 'backwards' } as const
/** The row back in the field's place, its card spreading away (panel.css: yl-card-spread). */
const BACK_MS = 300

/** How the name field's card covers its row: the scale that takes each of its edges out to
    the row's, and the point it scales about. */
type Cover = { scale: string; origin: string }

/** Worked out from the card at rest (its scale 1), and kept on it for when it goes. */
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

/** The row back where the name field was: its grey comes back and the field's card spreads
    out to its edges as it fades (panel.css, .yl-tree__row[data-back]). */
function runBack(row: HTMLElement | undefined, cover: Cover | undefined) {
  if (!row || !cover || reducedMotion()) return
  row.style.setProperty('--yl-cover', cover.scale)
  row.style.setProperty('--yl-cover-at', cover.origin)
  row.dataset['back'] = ''
  window.setTimeout(() => delete row.dataset['back'], BACK_MS)
}

/** A still copy of the name field, as it looks at rest: its opening animations off, and
    the name typed in it. */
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
const MOD = MAC ? '⌘' : 'Ctrl+'

type Listing = { entries: FileEntry[]; error?: string }
/** A name field in the tree: renaming a row, or a new file or folder in `dir`. */
type Editing =
  | { kind: 'rename'; path: string; /** The row's grey as it was. */ was?: string }
  | { kind: 'new'; dir: string; folder: boolean }

// Paths in the tree are the system's own (\ on Windows): see paths.ts.
const join = joinPath
const parentOf = dirName
const baseOf = baseName
const inside = isInside

export function FilesPane({ active }: PaneProps) {
  const folder = useFolder()
  const root = folder.path
  const [tree, setTree] = useState<Record<string, Listing>>({})
  const [openDirs, setOpenDirs] = useState<string[]>([])
  const [more, setMore] = useState<string[]>([])
  // The file on view (`key`: one per opening, so a rename keeps its editor), and whether
  // it's in (it stays drawn while it slides away).
  // `focus`: the editor takes the keys as it opens (a file from Go to file).
  const [file, setFile] = useState<{
    path: string
    key: number
    view: FileView | null
    focus?: boolean
  } | null>(null)
  const [viewing, setViewing] = useState(false)
  const pushes = useRef(0)
  const [spins, setSpins] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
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
  // Go to file (⌘P): open, or fading away.
  const [quick, setQuick] = useState<'open' | 'closing' | null>(null)
  const viewer = useRef<ViewerHandle>(null)
  // Where the rows were before a change (settle), and the entry it made, lit a moment.
  const flipFrom = useRef<Snapshot | null>(null)
  // The entry a name field made, which flies from the field only if it lands there.
  const flipField = useRef<{
    key: string
    copy: HTMLElement | null
    box?: DOMRect
    cover?: Cover | undefined
  } | null>(null)
  /** A rename let go: its row, back, to run the field's card back out over. */
  const letGo = useRef<{ path: string; cover: Cover | undefined } | null>(null)
  const [fresh, setFresh] = useState<string | null>(null)

  const list = async (dir: string) => {
    const listing = await listFolder(dir)
    setTree((all) => ({ ...all, [dir]: listing }))
    return listing
  }

  /** Reads folders again, then puts them in with the rest of a change in one go, every row
      gliding from where it was. `landing`: the row a key's entry comes from (a dragged
      row, or the name field), so it flies from there to its place. From the name field it
      flies only if its place is where the field was: travelling, it would cover the rows
      it passed (a file in the folder seemed to vanish as a new one sorted past it), so
      instead the field fades where it was, the rows close up, and the entry comes in where
      it sorts. */
  const settle = async (
    dirs: string[],
    change: () => void,
    landing?: { key: string; from: Element | null | undefined; field?: boolean },
  ) => {
    const unique = [...new Set(dirs)]
    const listings = await Promise.all(unique.map((dir) => listFolder(dir)))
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

  // The glide, once the change is drawn.
  useLayoutEffect(() => {
    const el = treeEl.current
    const from = flipFrom.current
    if (!el || !from) return
    flipFrom.current = null
    const field = flipField.current
    flipField.current = null
    const was = field && from.get(field.key)
    const row = field ? rowOf(field.key) : undefined
    let stays = false
    if (field && was && row) {
      const now = row.getBoundingClientRect()
      stays = Math.abs(now.top - was.box.top) <= now.height / 2
      if (!stays) from.delete(field.key)
    }
    play(el, from, QUICK_LEAVE)
    // Where the field was: its name is the row's now, and its card spreads away over it.
    if (stays) runBack(row, field?.cover)
    // Elsewhere: the field fades where it was, quickly, so its name is gone before the
    // rows closing up under it get there.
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

  /** The name field's row, where a new or renamed entry flies from. */
  const fieldRow = () => treeEl.current?.querySelector('.yl-tree__editing > .yl-tree__row')
  const rowOf = (path: string) =>
    [...(treeEl.current?.querySelectorAll<HTMLElement>('.yl-tree__row[data-path]') ?? [])].find(
      (row) => row.dataset['path'] === path,
    )
  const say = (text: string) => setNotice({ text, at: Date.now() })

  // Another project: start over.
  useEffect(() => {
    setTree({})
    setOpenDirs([])
    setMore([])
    setFile(null)
    setViewing(false)
    setSelected(null)
    setEditing(null)
    setQuick(null)
  }, [root])

  // The top folder as it comes up (and the open ones again on refresh).
  useEffect(() => {
    if (!active || !root) return
    void list(root)
    for (const dir of openDirs) void list(dir)
    preloadFiles(root)
    // Only on coming up, another project or a refresh: not every time a folder opens.
  }, [active, root, spins])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  const openDir = async (dir: string) => {
    if (dir === root || openDirs.includes(dir)) return
    // Read first, then open, so it glides open with its entries in it.
    if (!tree[dir]) await list(dir)
    setOpenDirs((all) => (all.includes(dir) ? all : [...all, dir]))
  }

  const toggle = async (dir: string) => {
    if (openDirs.includes(dir)) {
      setOpenDirs((all) => all.filter((one) => !inside(one, dir)))
      // A selection inside goes to the folder, where it can be seen.
      setSelected((now) => (now && now !== dir && inside(now, dir) ? dir : now))
      return
    }
    await openDir(dir)
  }

  const show = async (path: string, focus = false) => {
    if (root && inside(path, root)) noteOpened(root, relativeTo(path, root))
    pushes.current++
    const key = pushes.current
    setFile({ path, key, view: null, focus })
    setViewing(true)
    const view = await readFile(path)
    setFile((now) => (now?.key === key ? { ...now, view } : now))
  }

  const back = () => {
    setViewing(false)
    // Gone once it has slid away, unless another file came in meanwhile.
    const push = pushes.current
    window.setTimeout(() => {
      if (pushes.current === push) setFile(null)
    }, PUSH_MS)
  }

  /* ---------- Go to file ---------- */

  const openQuick = () => {
    if (root) setQuick('open')
  }

  const closeQuick = (refocus = true) => {
    setQuick((now) => (now === 'open' ? 'closing' : now))
    window.setTimeout(() => setQuick((now) => (now === 'closing' ? null : now)), QUICK_CLOSE_MS)
    if (refocus) viewer.current?.focus()
  }

  // ⌘P while Files is up.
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

  /** A file from Go to file: opened, with the folders on the way to it opened in the tree
      behind (so Back finds it there, selected). A file with unsaved changes asks first. */
  const goTo = (relative: string) => {
    if (!root) return
    const path = join(root, relative)
    closeQuick(false)
    if (viewing && file?.path === path) return viewer.current?.focus()
    const go = async () => {
      setSelected(path)
      void show(path, true)
      let dir = root
      for (const part of relative.split('/').slice(0, -1)) {
        dir = join(dir, part)
        await openDir(dir)
      }
    }
    if (viewing && viewer.current) viewer.current.leave(() => void go())
    else void go()
  }

  /* ---------- Changing the tree ---------- */

  /** Whether a row shows: every folder above it, up to the project's, is open. */
  const shows = (path: string) => {
    for (let dir = parentOf(path); root && dir !== root && inside(dir, root); dir = parentOf(dir))
      if (!openDirs.includes(dir)) return false
    return true
  }

  /** Where a new file goes: into the selected folder, beside the selected file, or the top.
      A selection tucked away in a closed folder doesn't count (the field would open out of
      sight in there). */
  const targetDir = () => {
    if (!root || !selected || !inside(selected, root) || selected === root || !shows(selected))
      return root
    const isDir = tree[parentOf(selected)]?.entries.find((one) => one.name === baseOf(selected))
    return isDir?.dir ? selected : parentOf(selected)
  }

  const startNew = async (folderNew: boolean, dir = targetDir()) => {
    if (!dir) return
    await openDir(dir)
    setEditing({ kind: 'new', dir, folder: folderNew })
  }

  /** Open folders, the selection and the file on view follow a move or rename. */
  const followMove = (from: string, to: string) => {
    const swap = (path: string) => (inside(path, from) ? to + path.slice(from.length) : path)
    setOpenDirs((all) => all.map(swap))
    setSelected((now) => now && swap(now))
    setFile((now) => now && { ...now, path: swap(now.path) })
    setTree((all) => Object.fromEntries(Object.entries(all).map(([dir, v]) => [swap(dir), v])))
  }

  const create = async (dir: string, name: string, folderNew: boolean) => {
    const path = join(dir, name)
    const done = await createEntry(path, folderNew)
    if (!done.ok)
      return done.error === 'exists' ? `“${name}” is already here.` : "Couldn't make it."
    // What shows in this folder: the entry, or the first folder of a name with folders in it.
    const top = join(dir, splitPath(name)[0]!)
    await settle(
      [dir],
      () => {
        setEditing(null)
        setSelected(path)
        setFresh(top)
      },
      { key: top, from: fieldRow(), field: true },
    )
    // A name with folders in it: open the way to it.
    const parts = splitPath(name).slice(0, -1)
    let at = dir
    for (const part of parts) {
      at = join(at, part)
      await openDir(at)
    }
    // Opened once it has landed in the tree, so you see where it went.
    if (!folderNew) window.setTimeout(() => void show(path), reducedMotion() ? 0 : LANDED_MS)
    return null
  }

  const rename = async (path: string, name: string) => {
    if (hasSep(name)) return 'A name can’t have a / in it.'
    const to = join(parentOf(path), name)
    const done = await renameEntry(path, to)
    if (!done.ok)
      return done.error === 'exists' ? `“${name}” is already here.` : "Couldn't rename it."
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
    const done = await renameEntry(from, to)
    if (!done.ok) {
      say(
        done.error === 'exists'
          ? `There's already a “${baseOf(from)}” in ${into === root ? 'the top folder' : baseOf(into)}.`
          : "Couldn't move it.",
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
    const done = await copyEntry(path, join(at, name))
    if (!done.ok) return say("Couldn't duplicate it.")
    await settle([at], () => {
      setSelected(join(at, name))
      setFresh(join(at, name))
    })
  }

  const trash = async (path: string) => {
    if (!(await trashEntry(path))) return say(`Couldn't move it to the ${TRASH}.`)
    if (file && inside(file.path, path)) back()
    await settle([parentOf(path)], () => {
      setOpenDirs((all) => all.filter((one) => !inside(one, path)))
      setSelected(null)
    })
  }

  /* ---------- Menu ---------- */

  const isDirPath = (path: string) =>
    path === root || !!tree[parentOf(path)]?.entries.find((one) => one.name === baseOf(path))?.dir

  const menuChoices = (path: string, dir: boolean): Choice[] => {
    const top = path === root
    const all: (Choice | false)[] = [
      !dir && { id: 'open', label: 'Open', icon: <FileIcon /> },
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
    else if (id === 'copy-path') void navigator.clipboard.writeText(path)
    else if (id === 'copy-relative') void navigator.clipboard.writeText(path.slice(root.length + 1))
    else if (id === 'reveal') revealEntry(path)
  }

  const openMenu = (
    e: { clientX: number; clientY: number; currentTarget: HTMLElement },
    path: string,
  ) => {
    menuAnchor.current = e.currentTarget
    setSelected(path === root ? null : path)
    setMenu({ path, dir: isDirPath(path), point: { x: e.clientX, y: e.clientY } })
  }

  /* ---------- Keys ---------- */

  /** The rows you can see, in order (not those inside a closed folder). */
  const visibleRows = () =>
    [...(treeEl.current?.querySelectorAll<HTMLElement>('.yl-tree__row[data-path]') ?? [])].filter(
      (row) => !row.closest('.yl-acc:not([data-open])'),
    )

  /** The row's grey as it is now goes with the field, fading as its card draws in. */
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

  /* ---------- Dragging rows onto folders ---------- */

  const dragTo = (into: string) => ({
    onDragOver: (e: DragEvent) => {
      const from = dragging.current
      if (!from || !e.dataTransfer.types.includes(DRAG_TYPE) || !canDrop(from, into)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      if (drop !== into) setDrop(into)
      // Waiting on a closed folder opens it.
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

  /* ---------- Rows ---------- */

  const newField = (dir: string, depth: number) =>
    editing?.kind === 'new' &&
    editing.dir === dir && (
      <NameField
        key={`new-${editing.folder}`}
        depth={depth}
        icon={editing.folder ? <FolderIcon size={14} /> : <FileIcon size={14} />}
        initial=""
        isNew
        placeholder={editing.folder ? 'Folder name' : 'File name'}
        label={editing.folder ? 'New folder name' : 'New file name'}
        onDone={(name) => create(dir, name, editing.folder)}
        onCancel={() => setEditing(null)}
      />
    )

  /** A folder's entries, each a row; open folders with theirs under them. */
  const level = (dir: string, depth: number) => {
    const listing = tree[dir]
    if (!listing) return null
    if (listing.error) return <p className="yl-tree__note">Can't read this folder.</p>
    const field = newField(dir, depth)
    if (!listing.entries.length) {
      if (field) return field
      // The folder itself empty (a new chat's own folder, say): said in the middle, with a
      // way to start, rather than a lone quiet word at the top.
      if (dir === root)
        return (
          <Empty
            title="No files yet"
            detail="What you or the agent make in this folder shows up here."
            action={{
              label: 'New file',
              icon: <FilePlusIcon />,
              onClick: () => void startNew(false),
            }}
          />
        )
      return <p className="yl-tree__note">Empty</p>
    }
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
            <span className="yl-row__icon">
              <FileIcon size={14} />
            </span>
          )
          const row = renaming ? (
            <NameField
              depth={depth}
              icon={entry.dir ? <FolderIcon size={14} /> : <FileIcon size={14} />}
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
              onClick={() => {
                setSelected(path)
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
                  {(isOpen || tree[path]) && level(path, depth + 1)}
                </div>
              </div>
            </div>
          )
        })}
        {all.length < listing.entries.length && (
          <button
            className="yl-more"
            style={{ '--depth': depth } as CSSProperties}
            onClick={() => setMore((open) => [...open, dir])}
          >
            Show {listing.entries.length - all.length} more
          </button>
        )}
      </>
    )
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
      <PaneHead title="Files" detail={root ? folder.display : undefined}>
        {root && (
          <Tool
            label="Go to file"
            keys={`${MOD}P`}
            pressed={quick === 'open'}
            className="f-files-goto"
            onClick={openQuick}
          >
            <SearchIcon />
          </Tool>
        )}
        {/* The tree's tools, while it's the tree on view: a file open keeps only search. */}
        <ToolFold shown={!!root && !viewing}>
          <Tool label="New file" onClick={() => void startNew(false)}>
            <FilePlusIcon />
          </Tool>
          <Tool label="New folder" onClick={() => void startNew(true)}>
            <FolderPlusIcon />
          </Tool>
          <ToolFold shown={openDirs.length > 0}>
            <Tool label="Collapse all" onClick={() => setOpenDirs([])}>
              <CollapseIcon />
            </Tool>
          </ToolFold>
          <Tool label="Refresh" disabled={!root} onClick={() => setSpins((n) => n + 1)}>
            <span className="yl-spin" key={spins} data-run={spins > 0 || undefined}>
              <RefreshIcon />
            </span>
          </Tool>
        </ToolFold>
      </PaneHead>
      <div className="yl-pane__body yl-fs" data-viewing={viewing || undefined}>
        <div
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
              autoFocus={!!file.focus}
              active={active && viewing}
              onBack={back}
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
        // Move to Recycle Bin is longer than Move to Trash.
        width={WINDOWS ? 264 : 232}
        choices={menu ? menuChoices(menu.path, menu.dir) : []}
        value=""
        actions={trashAction}
        onPick={pick}
        onClose={() => setMenu(null)}
      />
    </>
  )
}

/** A name being typed into the tree, in a row's place: Enter keeps it, Escape (or leaving
    it empty or as it was) lets it go. A clash keeps it open with a note under it. */
function NameField({
  depth,
  icon,
  initial,
  label,
  placeholder,
  isNew = false,
  selectStem = false,
  was,
  onDone,
  onCancel,
}: {
  depth: number
  icon: ReactNode
  initial: string
  label: string
  placeholder?: string
  /** The row's grey as it was, fading as the field's card draws in (renaming). */
  was?: string | undefined
  /** A new entry's field: it opens out, and folds away when left empty. */
  isNew?: boolean
  /** Select the name without its extension (renaming a file). */
  selectStem?: boolean
  /** Resolves to a note when it couldn't be done. */
  onDone: (name: string) => Promise<string | null>
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const busy = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLSpanElement>(null)

  const cancel = () => {
    if (!isNew || reducedMotion()) return onCancel()
    if (leaving) return
    setLeaving(true)
    window.setTimeout(onCancel, FIELD_CLOSE_MS)
  }

  // The card draws in from the row's edges onto its place (a new entry's once its room has
  // opened); the text is where the row's was from the first frame.
  useLayoutEffect(() => {
    const box = card.current
    if (!box) return
    const { scale } = measureCover(box)
    if (reducedMotion()) return
    const delay = isNew ? 150 : 0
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
    if (busy.current) return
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
            if (e.key === 'Enter') {
              e.preventDefault()
              void finish()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
          onBlur={() => {
            if (!error) void finish()
          }}
        />
      </div>
      {error && <p className="yl-tree__error">{error}</p>}
    </div>
  )
}

/** What Files can ask of the file on view. */
type ViewerHandle = {
  /** Leave for `then` (another file), asking first if there are unsaved changes. */
  leave(then: () => void): void
  focus(): void
}

/** The file on view: its header (name, folder, size; Save and the agent while editing)
    over the editor, an image, or a note. */
function Viewer({
  ref,
  root,
  path,
  view,
  autoFocus,
  active,
  onBack,
}: {
  ref: Ref<ViewerHandle>
  root: string
  path: string
  view: FileView | null
  autoFocus: boolean
  active: boolean
  onBack: () => void
}) {
  const relative = relativeTo(path, root)
  const at = relative.lastIndexOf('/')
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const editor = useRef<EditorHandle>(null)
  const [dirty, setDirty] = useState(false)
  // Saving, or what needs an answer: unsaved changes on the way out, a file that changed
  // on disk, a save that failed.
  const [state, setState] = useState<'saving' | 'leaving' | 'changed' | 'failed' | null>(null)
  const mtime = useRef<number | undefined>(undefined)
  const dirtyNow = useRef(false)
  // Where to go once unsaved changes are answered: back to the tree, or another file.
  const then = useRef<() => void>(onBack)
  const text = view?.kind === 'text'
  const editable = text && !view.truncated

  useEffect(() => {
    mtime.current = view?.mtime
  }, [view])

  useEffect(() => {
    dirtyNow.current = dirty
  }, [dirty])

  // An image's bytes as something an <img> can show, let go when it's gone.
  useEffect(() => {
    if (view?.kind !== 'image' || !view.data) return
    const made = URL.createObjectURL(new Blob([view.data as BlobPart], { type: view.mime }))
    setUrl(made)
    return () => URL.revokeObjectURL(made)
  }, [view])

  // Changed on disk while it's open and unedited (back in the window): read again, quietly.
  useEffect(() => {
    if (!active || !editable) return
    const check = async () => {
      if (dirtyNow.current) return
      const fresh = await readFile(path)
      if (fresh.kind !== 'text' || fresh.truncated || fresh.mtime === mtime.current) return
      if (dirtyNow.current) return
      editor.current?.load(fresh.text ?? '')
      mtime.current = fresh.mtime
    }
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [active, editable, path])

  const save = async (force = false) => {
    const handle = editor.current
    if (!handle || !editable) return false
    const now = handle.text()
    setState('saving')
    const done = await writeFile(path, now, force ? undefined : mtime.current)
    if (done.ok) {
      mtime.current = done.mtime
      handle.saved(now)
      setState(null)
      return true
    }
    setState(done.error === 'changed' ? 'changed' : 'failed')
    return false
  }

  const reload = async () => {
    const fresh = await readFile(path)
    if (fresh.kind === 'text') {
      editor.current?.load(fresh.text ?? '')
      mtime.current = fresh.mtime
    }
    setState(null)
  }

  // The agent box's way to the file: it saves first, reads the agent's change in, and can
  // put it back.
  const agent: EditorAgent = {
    root,
    save: () => save(),
    reload: async () => {
      const fresh = await readFile(path)
      if (fresh.kind !== 'text' || fresh.truncated) return null
      editor.current?.load(fresh.text ?? '')
      mtime.current = fresh.mtime
      return fresh.text ?? ''
    },
    restore: async (before) => {
      const done = await writeFile(path, before)
      if (!done.ok) return false
      mtime.current = done.mtime
      editor.current?.load(before)
      return true
    },
  }

  const head = useRef<HTMLDivElement>(null)
  const leave = (next: () => void = onBack) => {
    then.current = next
    if (!dirty) return next()
    setState('leaving')
    // Not saved: the view shakes its head, each time you try (the user's ask).
    const page = head.current?.closest<HTMLElement>('.yl-files__view')
    if (page && !reducedMotion())
      page.animate(SHAKE, { duration: SHAKE_MS, easing: 'ease-out', composite: 'add' })
  }

  useImperativeHandle(ref, () => ({
    leave,
    focus: () => editor.current?.focus(),
  }))

  const lines = text ? (view.text ?? '').replace(/\n$/, '').split('\n').length : 0

  return (
    <>
      <div ref={head} className="yl-view__head">
        <button className="nd-top__icon yl-tool" aria-label="Back to files" onClick={() => leave()}>
          <ArrowIcon />
        </button>
        <span className="yl-view__name">{relative.slice(at + 1)}</span>
        <span
          className="yl-view__dot"
          data-shown={dirty || undefined}
          role={dirty ? 'img' : undefined}
          aria-label={dirty ? 'Edited' : undefined}
          aria-hidden={!dirty || undefined}
        />
        <span className="yl-view__dir">{at > 0 ? relative.slice(0, at) : ''}</span>
        {state === 'leaving' ? (
          <span className="yl-view__question" role="alert">
            Save changes?
            <button
              className="yl-view__action"
              onClick={() => {
                setState(null)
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
        ) : (
          <>
            {state === 'failed' ? (
              <span className="yl-view__size yl-view__failed">Couldn't save</span>
            ) : (
              view &&
              view.kind !== 'missing' && (
                // Edited, it folds away as Save comes in, and back once saved.
                <span className="yl-view__size" data-hidden={dirty || undefined}>
                  {size && `${size.w} × ${size.h} · `}
                  {text ? `${lines.toLocaleString()} lines · ` : ''}
                  {bytes(view.size)}
                </span>
              )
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
      <div className="yl-view__body" data-editor={editable || undefined}>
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
                autoFocus={autoFocus}
                onDirty={setDirty}
                onSave={() => void save()}
                {...(editable && host.available ? { agent } : {})}
              />
            </Suspense>
            {view.truncated && (
              <p className="yl-view__note">
                Too long to edit here: these are its first {bytes(view.text?.length ?? 0)}.
              </p>
            )}
          </>
        ) : view.kind === 'image' ? (
          <div className="yl-view__image">
            {url && (
              <img
                src={url}
                alt={relative}
                onLoad={(e) =>
                  setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                }
              />
            )}
          </div>
        ) : (
          <Empty
            title={view.kind === 'binary' ? 'A binary file' : "Can't read this file"}
            detail={view.kind === 'binary' ? 'There are no lines to show.' : 'It may have moved.'}
          />
        )}
      </div>
    </>
  )
}

/** The text as plain numbered lines, while the editor loads (so nothing blinks). */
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
