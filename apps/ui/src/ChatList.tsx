import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  beforeChatsChange,
  markChats,
  renameChat,
  useChatReady,
  useChats,
  useChatsKnown,
  wholeChat,
} from './chat/store'
import { chatMarkdown } from './chat/copy-markdown'
import { grouped } from './chat/words'
import { useAgents } from './agents'
import { sameSource } from './engine/core/sources'
import { useDiscard } from './chat/Discard'
import { freeEscape } from './chat/escape'
import type { ProjectFolder } from '@yolren/contracts'
import { ChoiceMenu, type Choice } from './ChoiceMenu'
import {
  FIRST,
  foldChats,
  isPutAway,
  listed,
  loadChats,
  loadView,
  marked,
  organize,
  pinsOf,
  placesNow,
  projectGroupOf,
  projectsOf,
  rankOf,
  rowAge,
  rowTime,
  runningLook,
  saveChats,
  saveView,
  type Chat,
  type ChatStatus,
  type Hold,
  type Organize,
  type Places,
  type Section,
  type Sort,
  type View,
} from './chats'
import { beforeKey, play, snapshot, stillCopy, type Snapshot } from './flip'
import { FoldedRows } from './FoldedRows'
import { WindowedRows } from './WindowedRows'
import { host } from './host'
import { archivable, onMenuCommand } from './desktopMenu'
import { ChatMenu } from './features/menubar/ChatMenu'
import { IconMenu } from './IconMenu'
import {
  ActivityIcon,
  CheckDiscIcon,
  CopyIcon,
  FailedIcon,
  ForkIcon,
  ListIcon,
  NewTabIcon,
  NoFolderIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RunningIcon,
  TimelineIcon,
  TrashIcon,
  UnreadIcon,
  WaitingIcon,
} from './icons'
import { eachFew } from './each-few'
import { NameField } from './NameField'
import { cleanName } from './names'
import { bezier, reducedMotion, tween } from './pages/motion'
import { isCut, whenCut } from './settings/cut'
import { allProjects, setProjectLook, useWorkspace } from './workspace'
import {
  CheckIcon,
  ChevronIcon,
  DotsIcon,
  FolderIcon,
  ProjectIcon,
  SortIcon,
} from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { NO_FOLDER, type Project } from './places'
import { colorClass } from './projectLook'
import { PRODUCT_NAME } from './product'
import { WorkingMark } from './WorkingMark'
import {
  ArchiveIcon,
  BellIcon,
  SnoozeIcon,
  ToTopIcon,
  UnarchiveIcon,
  WakeIcon,
} from './features/sidebar/icons'
import { FolderGlyph, FolderMenu, MoveMenu, type Moved } from './features/folders/FolderMenu'
import { followPointer, overAt, overFolders, targetOf, type Target } from './features/folders/drag'
import {
  changeFolder,
  foldersNow,
  makeFolder,
  moveFolder,
  placeProjects,
  useDropFolder,
  useFolders,
} from './features/folders/folders'
import { openNewProject } from './projectDialog'
import { FoldersIcon } from './features/folders/FoldersIcon'
import { foldersIn, LONGEST_NAME, newName, pathTo } from './features/folders/tree'
import './styles/features/folders.css'
import { CarryMenu } from './features/carry/CarryMenu'
import { carryOn } from './features/carry/carry'
import {
  actsFor,
  between,
  lossWords,
  putAwayWords,
  putBack,
  toggled,
  workingIn,
  type Chosen,
} from './features/sidebar/choose'
import { deleteChats } from './features/sidebar/deleting'
import { isMuted, setMuted, useMuted } from './features/sidebar/muted'
import { LINE_ICON, ProjectLine, ProjectName } from './features/sidebar/ProjectLine'
import { ProjectMenu } from './features/sidebar/ProjectMenu'
import { OTHERS, WhereMenu } from './features/sidebar/WhereMenu'
import {
  loadChatOrder,
  loadProjectOrder,
  moveId,
  moveIds,
  saveChatOrder,
  saveProjectOrder,
} from './features/sidebar/order'
import { restOff, restOn } from './features/sidebar/rest'
import { clearShifts, heldAmong, showShifts, slotAt, type Held } from './features/sidebar/slots'
import { SelectBar, type Asking } from './features/sidebar/SelectBar'
import { backLong, backShort, snoozeTimes } from './features/sidebar/snooze'
import { createStill } from './features/sidebar/still'
import {
  archiveChat,
  archiveChats,
  pinChats,
  placed,
  renamePlace,
  sayNotice,
  shelved,
  snoozeChat,
  snoozeChats,
  usePlaces,
  useWishes,
} from './features/sidebar/store'
import { copyText } from './clipboard'
import { checkoutOf, real as hasServer } from './features/git/where'
import { dayAndTime } from './when'

const ORGANIZE: (Choice & { id: Organize })[] = [
  { id: 'project', label: 'Projects', detail: 'Each project’s chats', icon: <FolderIcon /> },
  {
    id: 'activity',
    label: 'Activity',
    detail: 'What needs you comes first',
    icon: <ActivityIcon />,
  },
  { id: 'date', label: 'Timeline', detail: 'Today, yesterday, earlier', icon: <TimelineIcon /> },
  { id: 'list', label: 'All chats', detail: 'One list, newest first', icon: <ListIcon /> },
]

const SAID: Record<ChatStatus, string> = {
  idle: '',
  running: 'Running',
  waiting: 'Needs you',
  failed: 'Failed',
  ready: 'New',
  // Cut when the app closed: the word the chat page uses for a stopped turn; no mark of its own.
  stopped: 'Stopped',
}

/** The example chats are the designer's demo's (a plain browser with no host and no server):
    never next to real ones. */
const EXAMPLES = host.demo

const NONE: ReadonlySet<string> = new Set()
/** A Mac's laptop has no other key for it. */
const MAC = navigator.userAgent.includes('Mac')
const deletes = (e: KeyboardEvent<HTMLElement>) =>
  (e.key === 'Delete' || (MAC && e.key === 'Backspace')) && !e.altKey && !e.shiftKey
/** How many chats' own folders are looked at at a time. */
const LOOK_AT = 6

const { stir, leave, keep, hold: holdPlaces, beforeMove, useHeld } = createStill<Places>()

/** From one row to the next: of one line under its project, and of two anywhere else
    (styles/features/side-lists.css). */
const STEP = 30
const TALL = 46
const DRAG_FROM = 4
const SLACK = 12
const EDGE = 28
const HEAD_ICON = 10 + 8 - 4
const MORE_ICON = 11
const RETURN = { duration: 200, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

type Drag = {
  id: string
  /** The other chosen chats that go with it, in the list's order. */
  others: string[]
  from: number | null
  over: number | null
  box: DOMRect
  dx: number
  dy: number
  returning: boolean
  /** Where in its project the chat would land (an index among the project's chats
      without it), while it's held over that project's rows. */
  place?: number | null
  /** The pointer is over the list (a pinned chat let go there is unpinned; outside it,
      nothing changes). */
  inside?: boolean
}

/** A project or a folder held to be put somewhere else: its row's box and how far it has moved. */
type Lifted = { id: string; box: DOMRect; dx: number; dy: number }
/** Where what is held would go: into a folder, or out of all of them; or before a folder there. */
type Into = {
  folder: string | null
  /** The line it would stand at instead: over this folder, or under that one. */
  before?: string | undefined
  after?: string | undefined
}
type ProjectSection = Extract<Section, { kind: 'project' }>

/** A little longer than a fold takes to open (.yl-acc: 220ms) and rows take to glide to a new place
    (flip.ts: 340ms). */
const REVEAL_MS = 360
const REVEAL_EASE = bezier(0.25, 1, 0.5, 1)

/** Brings a row out of sight to the list's middle: over a screen's height it glides, and what is
    further away than that it jumps first (a list of hundreds would rush by). Where the row is, is
    asked in every frame: Archived opens for the chat that's up, and until it has, the list is too
    short to go to it. A press, a key or the wheel in the list ends it. Returns what stops it. */
function bringIntoView(
  area: HTMLElement,
  rowNow: () => HTMLElement | null | undefined,
  atOnce: boolean,
): () => void {
  let glide: number | null = null
  const follow = (left: number) => {
    const row = rowNow()
    const view = area.getBoundingClientRect()
    if (!row || !view.height) return
    const box = row.getBoundingClientRect()
    const middle = box.top + box.height / 2
    if (glide === null && middle > view.top && middle < view.bottom) return
    const by = middle - (view.top + view.height / 2)
    glide ??= atOnce ? 0 : Math.sign(by) * Math.min(Math.abs(by), view.height)
    area.scrollTop += by - glide * left
  }
  const taken = new AbortController()
  const halt = tween(1, 0, REVEAL_MS, REVEAL_EASE, follow, () => taken.abort())
  const stop = () => {
    halt()
    taken.abort()
  }
  for (const type of ['wheel', 'pointerdown', 'keydown'])
    area.addEventListener(type, stop, { passive: true, signal: taken.signal })
  return stop
}

const shownRow = (row: HTMLElement) =>
  row.getClientRects().length > 0 && !row.closest('.yl-acc:not([data-open])')

export function Mark({
  status,
  id,
  agent,
}: {
  status: ChatStatus | null
  id: string
  agent?: string
}) {
  // Which agent works on it: its own mark, one calm sign (WorkingMark.tsx).
  if (status === 'running')
    return agent ? <WorkingMark agent={agent} /> : <RunningIcon {...runningLook(id)} />
  if (status === 'failed') return <FailedIcon />
  if (status === 'waiting') return <WaitingIcon />
  if (status === 'ready') return <span className="yl-dot" />
  return null
}

/** What a folded project's row shows for its chats: one that waits for you, one that failed and
    you haven't seen yet, one that works, one with something new. */
function loudest(chats: Chat[]): ChatStatus | null {
  const has = (status: ChatStatus) => chats.some((chat) => chat.status === status)
  if (has('waiting')) return 'waiting'
  if (chats.some((chat) => chat.status === 'failed' && chat.unread !== false)) return 'failed'
  if (has('running')) return 'running'
  if (has('ready')) return 'ready'
  return null
}

/** A chat's hint: the whole of a name that is cut off, and the day and hour its row has short. */
const chatHint = (title: string, time: string) => ({
  onPointerEnter: ({ currentTarget: at }: ReactPointerEvent<HTMLElement>) => {
    const day = time.charAt(0).toUpperCase() + time.slice(1)
    const words = [isCut(at) ? title : null, day].filter(Boolean).join('\n')
    if (words) at.title = words
    else at.removeAttribute('title')
  },
})

/** What a project with no chat of its own to list says: `chats` are those that are its, all of them
    pinned, archived or snoozed, so listed elsewhere. */
function emptyWords(chats: Chat[]): string {
  if (!chats.length) return 'No chats yet'
  const its = chats.length === 1 ? 'Its chat is' : 'Its chats are'
  if (chats.every((one) => one.archived)) return `${its} archived`
  if (chats.every((one) => !one.archived && one.snoozed !== undefined)) return `${its} snoozed`
  if (!chats.some(isPutAway)) return `${its} pinned`
  return 'No other chats'
}

function Count({ n }: { n: number }) {
  const [last, setLast] = useState(n)
  const [dir, setDir] = useState<1 | -1>(1)
  if (n !== last) {
    setLast(n)
    setDir(n < last ? -1 : 1)
  }
  return (
    <span className="yl-cgroup__count">
      <SwapText text={grouped(n)} dir={dir} />
    </span>
  )
}

export function ChatList({
  selected,
  onSelect,
  onNewChat,
  onGone,
  onReveal,
}: {
  selected: string | null
  onSelect: (id: string, another?: boolean) => void
  onNewChat: (project: string, another?: boolean) => void
  onGone: (id: string) => void
  /** The sidebar has to be open for what comes: a name is about to be typed in it. */
  onReveal?: () => void
}) {
  const [{ chats: examples, pinned: kept }, setData] = useState(() => loadChats(EXAMPLES))
  const real = useChats()
  const known = useChatsKnown()
  const { opened, fresh, show: toShow } = useWorkspace()
  const glyphOf = (id: string) => opened.find((one) => one.id === id)?.icon
  const hueOf = (id: string) => opened.find((one) => one.id === id)?.color
  const [lookFor, setLookFor] = useState<string | null>(null)
  const lookAnchor = useRef<HTMLElement | null>(null)
  // TasteCode's server keeps the pins, what's archived and the projects (features/sidebar);
  // a change of yours shows over them until it says the same.
  const wishes = useWishes()
  const places = placed(usePlaces(), wishes)
  const chats = [...real.map((one) => listed(shelved(one, wishes))), ...examples]
  const pinned = pinsOf(kept, chats)
  const [view, setViewState] = useState(loadView)
  // The order you dragged a project's chats into (0.5.1's carried over until you move one).
  const [order, setOrderState] = useState(loadChatOrder)
  const [now, setNow] = useState(() => Date.now())
  const [hold, setHold] = useState<Hold | null>(null)
  // The places the rows keep while the pointer is at them (features/sidebar/still).
  const held = useHeld()
  const [menu, setMenu] = useState<
    'organize' | 'chat' | 'chosen' | 'project' | 'where' | 'carry' | 'folder' | 'move' | null
  >(null)
  // Several chats chosen (features/sidebar/choose); none: a click opens a chat, as ever.
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)
  // Where a range begins, the chat chosen last by itself, and what was chosen besides it.
  const range = useRef<{ from: string | null; base: ReadonlySet<string> }>({
    from: null,
    base: NONE,
  })
  /** The project whose menu began it: All means its chats. */
  const chooseIn = useRef<string | null>(null)
  /** Counts what was asked to be deleted: an answer that comes for an earlier one is late. */
  const looks = useRef(0)
  const [menuChat, setMenuChat] = useState<string | null>(null)
  // The projects its chat can be carried on in, as they were when that was asked for.
  const [carryPlaces, setCarryPlaces] = useState<Project[]>([])
  // A project's menu (right-click on its row), and a project being renamed.
  const [menuProject, setMenuProject] = useState<string | null>(null)
  const [renamingProject, setRenamingProject] = useState<string | null>(null)
  // The chat on whose row that project was pressed (ProjectLine); null: its own row.
  const [line, setLine] = useState<string | null>(null)
  // Archived opens on demand, as the classic client's did.
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [snoozedOpen, setSnoozedOpen] = useState(false)
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const [menuKeys, setMenuKeys] = useState(false)
  /** The project's menu hangs from the three dots on its row, not from the row. */
  const [menuDots, setMenuDots] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  // A project being dragged to a new place: its copy under the pointer.
  const [lifted, setLifted] = useState<Lifted | null>(null)
  const liftedCopy = useRef<HTMLDivElement>(null)
  const [projectOrder, setProjectOrder] = useState(loadProjectOrder)
  // The folders projects are kept in (features/folders), one held, and where that would go.
  const filed = useFolders()
  const [liftedFolder, setLiftedFolder] = useState<Lifted | null>(null)
  const [into, setInto] = useState<Into | null>(null)
  // Folders dragged in from outside of the app.
  const dropFolder = useDropFolder()
  const [menuFolder, setMenuFolder] = useState<string | null>(null)
  const [moved, setMoved] = useState<Moved | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null)
  const [lookForFolder, setLookForFolder] = useState<string | null>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const scroller = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const pinsBox = useRef<HTMLDivElement>(null)
  const dropField = useRef<HTMLDivElement>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const organizeButton = useRef<HTMLButtonElement>(null)
  const menuAnchor = useRef<HTMLElement | null>(null)
  const menuReturn = useRef<HTMLElement | null>(null)
  const flipFrom = useRef<Snapshot | null>(null)
  const windowPlaces = useRef<(() => Snapshot) | null>(null)
  // All chats: the row the arrow keys last went to (kept made while not in view); `n` counts
  // the moves, so going back to the same row moves the focus again.
  const [aim, setAim] = useState<{ id: string; n: number } | null>(null)
  const suppressClick = useRef(false)
  const keepFocus = useRef(false)
  const editing = useRef<string | null>(null)
  const projectEditing = useRef<string | null>(null)
  const folderEditing = useRef<string | null>(null)
  /** The field a name is being written in, as it stood after the last change, and whose it is. */
  const nameField = useRef<{ of: string; field: HTMLInputElement } | null>(null)
  const slideBack = useRef<{ id: string; by: number } | null>(null)
  const refocus = useRef<string | null>(null)
  const refocusHead = useRef<string | null>(null)

  const projects = projectsOf(chats, EXAMPLES, places, projectOrder, view.sort, held, fresh)
  const projectOf = new Map(projects.map((one) => [one.id, one]))
  const {
    pinned: pins,
    sections,
    snoozed,
    archived,
  } = organize(
    chats,
    pinned,
    view,
    now,
    hold,
    projects,
    order,
    held,
    (project) => projectGroupOf(project, places) === 'pinned',
  )
  const label = ORGANIZE.find((one) => one.id === view.organize)!.label
  const projectSections = sections.filter((one) => one.kind === 'project')
  /** The folder a project is in; null: none. */
  const folderOf = (project: string) => {
    const at = filed.places[project]
    return at !== undefined && filed.folders.some((one) => one.id === at) ? at : null
  }
  /** What trades places with a project: those of its kind in the same folder. */
  const orderGroupOf = (project: Project) => {
    const group = projectGroupOf(project, places)
    return group && `${folderOf(project.id) ?? ''}/${group}`
  }
  /** What stands in a folder, or at the top of the list, in that order: the pinned projects, the
      folders, the rest. */
  const standingIn = (parent: string | null): (ProjectFolder | ProjectSection)[] => {
    const here = projectSections.filter((one) => folderOf(one.project.id) === parent)
    const isPinned = (one: ProjectSection) => projectGroupOf(one.project, places) === 'pinned'
    return [
      ...here.filter(isPinned),
      ...foldersIn(filed.folders, parent),
      ...here.filter((one) => !isPinned(one)),
    ]
  }
  /** Every chat listed in a folder, those of the folders in it too. */
  const chatsInside = (folder: string): Chat[] => [
    ...projectSections.flatMap((one) => (folderOf(one.project.id) === folder ? one.chats : [])),
    ...foldersIn(filed.folders, folder).flatMap((one) => chatsInside(one.id)),
  ]
  const archivedShown = archivedOpen || archived.some((chat) => chat.id === selected)
  const snoozedShown = snoozedOpen || snoozed.some((chat) => chat.id === selected)
  /** Those chosen that are still listed, in the list's order. */
  const listedAmong = (ids: ReadonlySet<string>) =>
    [...pins, ...sections.flatMap((one) => one.chats), ...snoozed, ...archived].filter((chat) =>
      ids.has(chat.id),
    )
  /** All but those put away. */
  const shownAbove = [...pins, ...sections.flatMap((one) => one.chats)]
  const chosenChats = chosen ? listedAmong(chosen.ids) : []
  const choosing = chosen !== null && (chosen.stays || chosenChats.length > 0)
  const dragged = drag ? chats.find((chat) => chat.id === drag.id) : undefined
  /** Its project, where its row says it: the copy under the pointer looks as the row did. */
  const draggedFrom =
    dragged && (drag?.box.height ?? 0) > STEP ? projectOf.get(dragged.project) : undefined

  const setChats = (change: (data: { chats: Chat[]; pinned: string[] }) => typeof data) =>
    setData((data) => {
      const next = change(data)
      saveChats(next.chats, next.pinned)
      return next
    })

  const setView = (next: View) => {
    setViewState(next)
    saveView(next)
  }

  const moving = (place?: Snapshot) => {
    if (!list.current) return
    // All chats makes only the rows near the visible part: the others' places come from it.
    const outside = windowPlaces.current?.()
    flipFrom.current = snapshot(
      list.current,
      outside?.size ? new Map([...outside, ...(place ?? [])]) : place,
    )
  }

  const setStatuses = (ids: readonly string[], status: ChatStatus) => {
    const theirs = ids.filter((id) => real.some((chat) => chat.id === id))
    if (theirs.length) markChats(theirs, status === 'ready')
    if (theirs.length === ids.length) return
    setChats(({ chats, pinned }) => ({
      chats: chats.map((chat) => (ids.includes(chat.id) ? { ...chat, status } : chat)),
      pinned,
    }))
  }
  const setStatus = (id: string, status: ChatStatus) => setStatuses([id], status)

  useEffect(() => {
    if (known && pinned.length !== kept.length) setChats(({ chats }) => ({ chats, pinned }))
  }, [known, pinned.length, kept.length])

  // The first list to come fades in where it stands: gliding, the projects that were there
  // before their chats would cross each other on the way down.
  const filled = useRef(known)
  useEffect(() => {
    filled.current = known
  }, [known])

  useEffect(
    () =>
      beforeChatsChange(() => {
        if (flipFrom.current) return
        moving()
        if (filled.current || !flipFrom.current) return
        const was: Snapshot = flipFrom.current
        flipFrom.current = new Map([...was].map(([key, place]) => [beforeKey(key), place]))
      }),
    [],
  )

  /** Whether the server keeps a chat's pin (it says one way or the other). */
  const keptThere = (id: string) => chats.find((chat) => chat.id === id)?.pinned !== undefined

  /** Pins chats together, or moves pinned ones: last, or at `to.at` among the pinned ones without
      the one held (`to.held`). */
  const pinAll = (ids: readonly string[], to?: { at: number; held: string }, place?: Snapshot) => {
    moving(place)
    pinChats(
      ids.filter((id) => !pinned.includes(id) && keptThere(id)),
      true,
    )
    // In sight for good now, so no longer snoozed.
    snoozeChats(
      chats.flatMap((chat) =>
        ids.includes(chat.id) && chat.snoozed !== undefined ? [chat.id] : [],
      ),
      null,
    )
    setChats(({ chats, pinned }) => ({
      chats,
      pinned: to
        ? moveIds([...pinned, ...ids.filter((id) => !pinned.includes(id))], to.held, ids, to.at)
        : [...pinned.filter((id) => !ids.includes(id)), ...ids],
    }))
  }
  const pin = (id: string, at?: number) =>
    pinAll([id], at === undefined ? undefined : { at, held: id })

  const unpinAll = (ids: readonly string[], place?: Snapshot) => {
    moving(place)
    pinChats(ids.filter(keptThere), false)
    setChats(({ chats, pinned }) => ({
      chats,
      pinned: pinned.filter((one) => !ids.includes(one)),
    }))
  }
  const unpin = (id: string) => unpinAll([id])

  /** The chats of a chat's project as the Projects view lists them (none in other views). */
  const projectChatsOf = (chat: Chat) => {
    if (view.organize !== 'project' || isPutAway(chat) || pinned.includes(chat.id)) return null
    const section = sections.find(
      (one) => one.kind === 'project' && one.project.id === chat.project,
    )
    return section ? section.chats.map((one) => one.id) : null
  }

  /** Moves a chat to `to` among its project's chats (counted without it), and `others` of them
      with it; that project keeps the order from then on. `taken`: where the rows glide from (a
      drag's rows, with the room they made), else where they are. */
  const reorder = (
    chat: Chat,
    ids: string[],
    to: number,
    taken?: Snapshot,
    others: readonly string[] = [],
  ) => {
    const next = moveIds(ids, chat.id, others, to)
    if (next.every((id, index) => id === ids[index])) return false
    if (taken) flipFrom.current = taken
    else moving()
    setOrderState((was) => {
      const changed = { ...was, [chat.project]: next }
      saveChatOrder(changed)
      return changed
    })
    return true
  }

  /** Archives chats, or snoozes them `until` then, and offers to take that back in one go. `of`:
      how many were chosen, those that stay included. */
  const putAwayAll = (ids: readonly string[], until?: number, of = ids.length) => {
    const [first] = ids
    if (first === undefined) return
    moving()
    if (hold && ids.includes(hold.id)) setHold(null)
    if (until === undefined) archiveChats(ids, true)
    else snoozeChats(ids, until)
    sayNotice(
      putAwayWords(ids.length, of, until === undefined ? undefined : backLong(until, Date.now())),
      (byKeys) => {
        moving()
        if (byKeys) refocus.current = first
        if (until === undefined) archiveChats(ids, false, true)
        else snoozeChats(ids, null, true)
      },
    )
  }
  const putAway = (id: string, until?: number) => putAwayAll([id], until)

  const snoozeAll = (ids: readonly string[], time: string, of?: number) => {
    const until = snoozeTimes(Date.now()).find((one) => one.id === time)?.at
    if (until !== undefined) putAwayAll(ids, until, of)
  }
  const snooze = (id: string, time: string) => snoozeAll([id], time)

  /** Deletes chats, with one Undo for all of them; the chat that was up comes up again with it. */
  const remove = (ids: readonly string[], discard: readonly string[] = []) => {
    const front = selected !== null && ids.includes(selected) ? selected : null
    // While they are gone the list forgets where they stood among the pinned ones.
    const pins = pinned.some((id) => ids.includes(id)) ? pinned : null
    moving()
    deleteChats(ids, {
      discard,
      back: (byKeys) => {
        moving()
        if (byKeys) refocus.current = ids[0] ?? null
        if (pins) setChats(({ chats, pinned }) => ({ chats, pinned: putBack(pinned, pins, ids) }))
        if (front) onSelect(front)
      },
    })
    for (const id of ids) onGone(id)
  }

  // The desktop menu's Pin or Unpin Chat and Archive Chat: the chat that's up (desktopMenu.ts).
  // Archive does what the row's Archive does, and only where the row's menu offers it.
  useEffect(() =>
    onMenuCommand((command) => {
      if (!selected) return
      if (command === 'toggleSessionPin') {
        if (pinned.includes(selected)) unpin(selected)
        else pin(selected)
      } else if (command === 'archiveSession') {
        const here = chats.find((chat) => chat.id === selected)
        if (archivable(here, pinned.includes(selected))) putAway(selected)
      }
    }),
  )

  const reorganize = (next: Organize) => {
    if (next === view.organize) return
    moving()
    setView({ ...view, organize: next })
  }

  /** Picking a sort applies it to everything, also where you had moved chats or projects. */
  const resort = (sort: Sort) => {
    const moved = projectOrder.length > 0 || Object.keys(order).length > 0
    if (sort === view.sort && !moved) return
    moving()
    if (moved) {
      setProjectOrder([])
      saveProjectOrder([])
      setOrderState({})
      saveChatOrder({})
    }
    setView({ ...view, sort })
  }

  const toggle = (which: 'collapsed' | 'more', key: string) =>
    setView({
      ...view,
      [which]: view[which].includes(key)
        ? view[which].filter((one) => one !== key)
        : [...view[which], key],
    })

  const open = (chat: Chat, another = false) => {
    if (menu) setMenu(null)
    if (chat.id === selected) return
    moving()
    setHold(chat.status === 'ready' ? { id: chat.id, status: 'ready' } : null)
    if (chat.status === 'ready') setStatus(chat.id, 'idle')
    onSelect(chat.id, another)
  }

  useEffect(() => {
    if (!hold || hold.id === selected) return
    moving()
    setHold(null)
  }, [selected])

  useEffect(() => beforeChatsChange(() => holdPlaces(() => placesNow(chats))))
  useEffect(() => beforeMove(() => moving()))
  // While several are chosen as well: a row that moved would be pressed in another's place.
  const busy =
    menu !== null ||
    renaming !== null ||
    renamingProject !== null ||
    renamingFolder !== null ||
    drag !== null ||
    lifted !== null ||
    liftedFolder !== null ||
    choosing
  useEffect(() => {
    keep(busy)
    return () => keep(false)
  }, [busy])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useLayoutEffect(() => {
    setHost(list.current?.closest<HTMLElement>('.nd') ?? null)
  }, [])

  useLayoutEffect(() => {
    const from = flipFrom.current
    flipFrom.current = null
    if (from && list.current) play(list.current, from)
    const head = refocusHead.current
    refocusHead.current = null
    if (head) {
      list.current
        ?.querySelector<HTMLElement>(`[data-flip="${CSS.escape(head)}"] .yl-cproj`)
        ?.focus({ preventScroll: true })
    }
    const id = refocus.current
    refocus.current = null
    if (id) {
      list.current
        ?.querySelector<HTMLElement>(`[data-flip="chat:${id}"] .yl-crow__main`)
        ?.focus({ preventScroll: true })
    }
    const slide = slideBack.current
    slideBack.current = null
    if (slide && !reducedMotion()) {
      list.current
        ?.querySelector<HTMLElement>(`[data-flip="chat:${slide.id}"] .yl-crow__text`)
        ?.animate([{ translate: `${-slide.by}px 0` }, { translate: '0 0' }], {
          duration: 320,
          easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
        })
    }
  })

  /* ---------- Several at once ---------- */

  /** The rows as they stand, without those of a folded project or folder, or behind "Show more". */
  const shownOrder = () => {
    const ids = pins.map((chat) => chat.id)
    const add = (key: string, all: Chat[], first: number) => {
      const more = view.more.includes(key)
      const { rows } = foldChats(all, first, selected, view.sort === 'updated', held)
      for (const row of rows) {
        if (!Array.isArray(row)) ids.push(row.id)
        else if (more) for (const chat of row) ids.push(chat.id)
      }
    }
    const inside = (parent: string | null) => {
      for (const one of standingIn(parent)) {
        if (view.collapsed.includes('kind' in one ? one.key : `folder:${one.id}`)) continue
        if ('kind' in one) add(one.key, one.chats, FIRST.project)
        else inside(one.id)
      }
    }
    if (view.organize === 'project') inside(null)
    for (const section of sections) {
      if (section.kind === 'flat') ids.push(...section.chats.map((chat) => chat.id))
      else if (section.kind === 'group' && !view.collapsed.includes(section.key))
        add(section.key, section.chats, FIRST.group)
    }
    if (snoozedShown) add('snoozed', snoozed, FIRST.group)
    if (archivedShown) add('archived', archived, FIRST.group)
    return ids
  }

  /** The list a chat stands in: its project, its group, Pinned, Snoozed, Archived. */
  const listOf = (id: string | null) => {
    const has = (all: Chat[]) => all.some((chat) => chat.id === id)
    if (has(pins)) return { key: 'pins', name: 'Pinned', chats: pins }
    const section = sections.find((one) => has(one.chats))
    if (section)
      return {
        key: section.key,
        name:
          section.kind === 'project'
            ? section.project.name
            : section.kind === 'group'
              ? section.label
              : '',
        chats: section.chats,
      }
    if (has(snoozed)) return { key: 'snoozed', name: 'Snoozed', chats: snoozed }
    if (has(archived)) return { key: 'archived', name: 'Archived', chats: archived }
    return null
  }

  const endChoosing = () => {
    looks.current += 1
    range.current = { from: null, base: NONE }
    chooseIn.current = null
    setAsking(null)
    setChosen(null)
  }

  /** One more, or one fewer. */
  const choose = (id: string) => {
    const next = toggled(choosing ? chosen : null, id)
    if (!next) return endChoosing()
    looks.current += 1
    range.current = { from: id, base: next.ids }
    setAsking(null)
    setChosen(next)
  }

  /** From the one chosen last (at first, the chat that's up) to this one. */
  const chooseTo = (id: string) => {
    const order = shownOrder()
    const { from, base } = range.current
    const start = from !== null && order.includes(from) ? from : selected
    looks.current += 1
    range.current = { from: start !== null && order.includes(start) ? start : id, base }
    setAsking(null)
    setChosen({
      ids: new Set([...base, ...between(order, range.current.from, id)]),
      stays: chosen?.stays ?? false,
    })
  }

  /** Shift and an arrow: the row beside it too, which has the focus then. */
  const chooseStep = (id: string, by: 1 | -1) => {
    const order = shownOrder()
    const next = order[order.indexOf(id) + by]
    if (next === undefined) return
    if (!choosing || range.current.from === null)
      range.current = { from: id, base: new Set([...(chosen?.ids ?? []), id]) }
    chooseTo(next)
    setAim((was) => ({ id: next, n: (was?.n ?? 0) + 1 }))
  }

  /** All of a project's chats or a group's, those behind "Show more" too: it opens. */
  const chooseAll = (list: { chats: Chat[] } | null) => {
    if (!list?.chats.length) return
    const all = new Set(list.chats)
    const keys = [
      ...sections,
      { key: 'snoozed', chats: snoozed },
      { key: 'archived', chats: archived },
    ]
      .filter((one) => one.chats.some((chat) => all.has(chat)))
      .map((one) => one.key)
    const ids = new Set([...(chosen?.ids ?? []), ...list.chats.map((chat) => chat.id)])
    looks.current += 1
    range.current = { from: range.current.from, base: ids }
    setAsking(null)
    setChosen({ ids, stays: chosen?.stays ?? false })
    if (keys.some((key) => !view.more.includes(key) || view.collapsed.includes(key)))
      setView({
        ...view,
        more: [...view.more.filter((key) => !keys.includes(key)), ...keys],
        collapsed: view.collapsed.filter((key) => !keys.includes(key)),
      })
  }

  /** What All means now: the project it was begun in, else the list of the chat chosen last. */
  const allHere = () => {
    const project = chooseIn.current
    if (project !== null && !chosenChats.length) {
      const own = sections.find((one) => one.kind === 'project' && one.project.id === project)
      // Begun on a chat's row, where its project has no heading: its chats wherever they stand.
      return own ?? { chats: shownAbove.filter((chat) => chat.project === project) }
    }
    return (
      listOf(range.current.from) ??
      listOf(selected) ??
      sections.find((one) => one.chats.length > 0) ??
      null
    )
  }

  /** Select in a chat's menu or a project's. */
  const startChoosing = (id: string | null, project: string | null = null) => {
    const ids: ReadonlySet<string> = id === null ? NONE : new Set([id])
    range.current = { from: id, base: ids }
    chooseIn.current = project
    setChosen({ ids, stays: true })
    if (project !== null && view.collapsed.includes(`project:${project}`))
      toggle('collapsed', `project:${project}`)
  }

  const acts = actsFor(chosenChats, pinned, isMuted)

  /** Whether the keyboard is in the list or its bar: then it needs a row to go on from. */
  const keyboardHere = () =>
    menu === 'chosen' ||
    (!!document.activeElement?.closest('.yl-chats, .f-choose-fold') &&
      !document.activeElement.closest('[inert]'))

  /** The row to go on from once these are gone: the next one after them, else the one before. */
  const rowBeside = (ids: readonly string[]) => {
    const order = shownOrder()
    const gone = new Set(ids)
    const last = order.findLastIndex((id) => gone.has(id))
    return (
      order.slice(last + 1).find((id) => !gone.has(id)) ??
      order.findLast((id) => !gone.has(id)) ??
      null
    )
  }

  const removeNow = (ids: readonly string[], discard: readonly string[]) => {
    const beside = keyboardHere() ? rowBeside(ids) : null
    endChoosing()
    remove(ids, discard)
    refocus.current = beside
  }

  /** Deletes chats with one Undo, and asks before only when more than their messages would go:
      a chat at work, work in a folder of its own that nobody saved. */
  const askDelete = async (ids: readonly string[]) => {
    if (!ids.length) return
    const run = (looks.current += 1)
    const own = hasServer()
      ? real.flatMap((one) => (one.checkout !== undefined && ids.includes(one.id) ? [one.id] : []))
      : []
    if (own.length) setAsking({ ids: [...ids], looking: true, title: '', detail: '', discard: [] })
    const states = await eachFew(own, LOOK_AT, checkoutOf)
    // Taken back, or something else was chosen meanwhile.
    if (run !== looks.current) return
    const lost = own.filter((_, i) => states[i]!.isolated && states[i]!.uncommitted)
    const unchecked = states.filter((one) => one.isolated && one.uncommitted && one.unchecked)
    const words = lossWords(ids.length, {
      working: workingIn(chats.filter((chat) => ids.includes(chat.id))),
      unsaved: lost.length - unchecked.length,
      unchecked: unchecked.length,
    })
    if (!words) return removeNow(ids, [])
    setChosen((was) => was ?? { ids: new Set(ids), stays: false })
    setAsking({ ids: [...ids], ...words, discard: lost })
  }

  const dontDelete = () => {
    looks.current += 1
    setAsking(null)
    refocus.current = range.current.from ?? asking?.ids[0] ?? null
  }

  /** The chosen ones of each project first in it, in the Projects view; the pinned ones first
      among the pinned. */
  const toTop = () => {
    const ids = chosenChats.map((chat) => chat.id)
    const moved: Record<string, string[]> = {}
    if (view.organize === 'project')
      for (const section of sections) {
        if (section.kind !== 'project') continue
        const all = section.chats.map((chat) => chat.id)
        const first = all.find((id) => ids.includes(id))
        if (first === undefined) continue
        const next = moveIds(all, first, ids, 0)
        if (next.some((id, i) => id !== all[i])) moved[section.project.id] = next
      }
    const firstPin = pinned.find((id) => ids.includes(id))
    const nextPins = firstPin === undefined ? pinned : moveIds(pinned, firstPin, ids, 0)
    const pinsMove = nextPins.some((id, i) => id !== pinned[i])
    if (!pinsMove && !Object.keys(moved).length) return null
    return { moved, pins: pinsMove ? nextPins : null }
  }

  const moveToTop = () => {
    const to = toTop()
    if (!to) return
    moving()
    setOrderState((was) => {
      const changed = { ...was, ...to.moved }
      saveChatOrder(changed)
      return changed
    })
    const { pins } = to
    if (pins) setChats(({ chats }) => ({ chats, pinned: pins }))
  }

  /** What the bar and the chosen chats' menu do. Done, nothing is chosen any more. */
  const doForChosen = (choice: string, time?: string) => {
    const of = chosenChats.length
    if (choice === 'remove') return void askDelete(acts.remove)
    if (choice === 'all') return chooseAll(allHere())
    const goes = choice === 'archive' || choice === 'snooze'
    const beside = !keyboardHere()
      ? null
      : goes
        ? rowBeside(choice === 'snooze' ? acts.snooze : (acts.archive?.ids ?? []))
        : (range.current.from ?? chosenChats[0]?.id ?? null)
    endChoosing()
    if (choice === 'pin') {
      if (acts.pin.on) pinAll(acts.pin.ids)
      else unpinAll(acts.pin.ids)
    } else if (choice === 'read' && acts.read) {
      const { ids, mark } = acts.read
      moving()
      if (hold && ids.includes(hold.id)) setHold(null)
      setStatuses(ids, mark === 'read' ? 'idle' : 'ready')
    } else if (choice === 'mute' && acts.mute) {
      for (const id of acts.mute.ids) setMuted(id, acts.mute.on)
    } else if (choice === 'archive' && acts.archive) {
      if (acts.archive.on) putAwayAll(acts.archive.ids, undefined, of)
      else {
        moving()
        archiveChats(acts.archive.ids, false)
      }
    } else if (choice === 'wake') {
      moving()
      snoozeChats(acts.wake, null)
    } else if (choice === 'snooze' && time !== undefined) {
      snoozeAll(acts.snooze, time, of)
    } else if (choice === 'top') moveToTop()
    refocus.current = beside
  }

  /** Escape and Delete anywhere in the list or its bar. */
  const onChooseKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || menu !== null || !choosing) return
    if ((e.target as HTMLElement).matches('input, textarea, [contenteditable="true"]')) return
    if (e.key === 'Escape') {
      if (asking) dontDelete()
      else {
        const from = range.current.from
        endChoosing()
        if ((e.target as HTMLElement).closest('.f-choose-fold')) refocus.current = from ?? selected
      }
    } else if (deletes(e) && chosenChats.length && !asking) void askDelete(acts.remove)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  // A press beside everything leaves no control with the focus, and a look at Settings leaves it on
  // the sidebar's own row: Escape ends it from there too. A menu has the key first; the chat's own
  // use of it (Find, then stopping the agent) is heard on the window, after this.
  useEffect(() => {
    if (!choosing) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!freeEscape(e)) return
      const at = e.target as Element
      if (at !== document.body && !at.closest?.('.nd-rail')) return
      e.preventDefault()
      endChoosing()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [choosing])

  const openOrganize = (fromKeys: boolean) => {
    if (menu === 'organize') return setMenu(null)
    menuReturn.current = organizeButton.current
    setMenuKeys(fromKeys)
    setMenu('organize')
  }

  const openChatMenu = (
    chat: Chat,
    anchor: HTMLElement,
    back: HTMLElement,
    fromKeys: boolean,
    point: { x: number; y: number } | null = null,
  ) => {
    menuAnchor.current = anchor
    menuReturn.current = back
    setMenuPoint(point)
    setMenuChat(chat.id)
    setMenuKeys(fromKeys)
    setMenu('chat')
  }

  const openChosenMenu = (
    anchor: HTMLElement,
    back: HTMLElement,
    fromKeys: boolean,
    point: { x: number; y: number } | null = null,
  ) => {
    menuAnchor.current = anchor
    menuReturn.current = back
    setMenuPoint(point)
    setMenuKeys(fromKeys)
    setMenu('chosen')
  }

  const closeMenu = (returnFocus: boolean, picked = false) => {
    setMenu(null)
    // What has moved is drawn anew elsewhere, and the row the focus went back to is gone with that.
    if (returnFocus && picked && menu === 'move' && moved)
      refocusHead.current =
        'folder' in moved ? `folder:${moved.folder}` : `project:${moved.project}`
    if (returnFocus && !keepFocus.current) {
      const back = menuReturn.current
      const moved =
        !back?.isConnected && (menu === 'where' || menu === 'project') && menuProject !== null
      ;(moved ? projectButton(menuProject, lineNow()) : back)?.focus({ preventScroll: true })
    }
    keepFocus.current = false
  }

  const menuOf = chats.find((chat) => chat.id === menuChat)
  // TasteCode's: a chat whose private checkout holds uncommitted work asks before it goes.
  const discard = useDiscard(menu === 'chat' && menuOf?.real ? menuOf.id : null)
  // TasteCode's: Copy as Markdown, for a chat whose messages are open here.
  const menuReady = useChatReady(menu === 'chat' && menuOf?.real ? menuOf.id : null)
  const menuMuted = useMuted(menuOf?.id ?? null)
  const { agents } = useAgents()
  const marks = menuOf && marked(menuOf)
  // The server's projects, or without one those opened here (and the demo's examples).
  const carryable = places
    ? places.some((one) => one.path !== menuOf?.project)
    : allProjects(opened).some((one) => one.id !== menuOf?.project)
  const chatChoices: Choice[] = menuOf
    ? [
        ...(menuOf.id === selected
          ? []
          : [{ id: 'tab', label: 'Open in new tab', icon: <NewTabIcon /> }]),
        {
          id: 'pin',
          label: pinned.includes(menuOf.id) ? 'Unpin' : 'Pin',
          icon: <PinIcon pinned={pinned.includes(menuOf.id)} />,
        },
        { id: 'rename', label: 'Rename', icon: <PencilIcon /> },
        { id: 'choose', label: 'Select', icon: <CheckDiscIcon size={14} /> },
        ...(marks
          ? [
              {
                id: 'read',
                label: marks === 'read' ? 'Mark as read' : 'Mark as unread',
                icon: <UnreadIcon />,
              },
            ]
          : []),
        ...(menuOf.real
          ? [
              {
                id: 'mute',
                label: menuMuted ? 'Unmute' : 'Mute',
                icon: <BellIcon off={!menuMuted} />,
              },
            ]
          : []),
        ...(menuReady ? [{ id: 'markdown', label: 'Copy as Markdown', icon: <CopyIcon /> }] : []),
        // Archive (and Snooze, in the tray below): where the server keeps it, and not a chat
        // that's pinned, in a turn or waiting for you (`archivable`).
        ...(menuOf.snoozed !== undefined
          ? [{ id: 'wake', label: 'Wake now', icon: <WakeIcon /> }]
          : []),
        ...(menuOf.archived === undefined
          ? []
          : menuOf.archived
            ? [{ id: 'archive', label: 'Unarchive', icon: <UnarchiveIcon /> }]
            : archivable(menuOf, pinned.includes(menuOf.id))
              ? [{ id: 'archive', label: 'Archive', icon: <ArchiveIcon /> }]
              : []),
      ]
    : []

  const pickForChat = (choice: string) => {
    if (!menuOf) return
    if (choice === 'rename') keepFocus.current = true
    doForChat(choice, menuOf)
  }

  /** What a chat's menu does, for its row's and the Mac's menu bar (features/menubar). */
  const doForChat = (choice: string, one: Chat) => {
    if (choice === 'tab') {
      open(one, true)
    } else if (choice === 'pin') {
      if (pinned.includes(one.id)) unpin(one.id)
      else pin(one.id)
    } else if (choice === 'rename') {
      startRename(one.id)
    } else if (choice === 'choose') {
      startChoosing(one.id)
    } else if (choice === 'read') {
      moving()
      if (hold?.id === one.id) setHold(null)
      setStatus(one.id, marked(one) === 'read' ? 'idle' : 'ready')
    } else if (choice === 'mute') {
      setMuted(one.id, !isMuted(one.id))
    } else if (choice === 'wake') {
      moving()
      snoozeChat(one.id, null)
    } else if (choice === 'archive') {
      if (!one.archived) return putAway(one.id)
      moving()
      archiveChat(one.id, false)
    } else if (choice === 'markdown') {
      const { id, title, project } = one
      void wholeChat(id)
        .then((data) => {
          if (!data) return
          const runner = data.info
            ? agents.find((one) => sameSource(one.id, data.info!.setup.agent))
            : undefined
          const agent = runner?.name
          // The model by the name the picker shows ("Opus 5.5"), not its code name.
          const modelId = data.info?.model ?? data.info?.setup.model
          const model = modelId
            ? (runner?.models?.find((one) => one.id === modelId)?.name ??
              runner?.models?.find((one) => one.id === data.info?.setup.model)?.name ??
              modelId)
            : undefined
          const text = chatMarkdown(
            {
              title,
              cwd: project,
              ...(agent ? { agent } : {}),
              ...(model ? { model } : {}),
              ...(data.partial ? { partial: true } : {}),
            },
            data.items,
          )
          return copyText(text)
        })
        // A refused write (the window not focused) is not left unhandled; like the other copy
        // buttons, nothing then says it was copied.
        .catch(() => {})
    }
  }

  /* ---------- A project's menu ---------- */

  /** The server's project a row stands for, if it is one (not No folder, not an example). */
  const placeOf = (id: string) => places?.find((one) => one.path === id)

  const openProjectMenu = (
    id: string,
    anchor: HTMLElement,
    back: HTMLElement,
    point: { x: number; y: number } | null,
    at: string | null = null,
  ) => {
    menuAnchor.current = anchor
    menuReturn.current = back
    setMenuPoint(point)
    setMenuProject(id)
    setLine(at)
    setMenuDots(false)
    setMenuKeys(point === null)
    setMenu('project')
  }

  /** The same, from the three dots on the project's row. */
  const openProjectDots = (id: string, dots: HTMLElement, fromKeys: boolean) => {
    openProjectMenu(id, dots, dots, null)
    setMenuDots(true)
    setMenuKeys(fromKeys)
  }

  /** What a chat's project opens, pressed on the chat's row. */
  const openWhere = (chat: Chat, button: HTMLElement, fromKeys: boolean) => {
    if (menu === 'where' && line === chat.id) return closeMenu(false)
    menuAnchor.current = button
    menuReturn.current = button
    setMenuPoint(null)
    setMenuProject(chat.project)
    setLine(chat.id)
    setMenuKeys(fromKeys)
    setMenu('where')
  }

  const whereChoices: Choice[] =
    menu === 'where'
      ? chats
          .filter((one) => one.project === menuProject && one.id !== line && !isPutAway(one))
          .sort(
            (a, b) =>
              rankOf(b, view.sort, held) - rankOf(a, view.sort, held) || a.id.localeCompare(b.id),
          )
          .slice(0, OTHERS)
          .map((one) => ({
            id: one.id,
            label: one.title,
            note: SAID[one.status] && <span className="yl-sr">, {SAID[one.status]}</span>,
            icon: <Mark status={one.status} id={one.id} agent={one.agent} />,
            end: rowAge(one, view.sort, now),
          }))
      : []

  const projectMenuOf = menuProject ? placeOf(menuProject) : undefined
  /** The real chats in the project the menu is for, the archived ones too. */
  const projectChats = projectMenuOf
    ? chats.filter((chat) => chat.real && chat.project === projectMenuOf.path)
    : []

  /** In place: on its own row, or on the chat's whose project was pressed (`at`). */
  const startProjectRename = (path: string, at: string | null = null) => {
    projectEditing.current = path
    setLine(at)
    setRenamingProject(path)
  }

  /** The button of a project: its own row, or the line on that chat's. */
  const projectButton = (path: string, at: string | null) =>
    list.current?.querySelector<HTMLElement>(
      at === null
        ? `[data-flip="project:${CSS.escape(path)}"] .yl-cproj`
        : `[data-flip="chat:${CSS.escape(at)}"] .f-where`,
    )

  /** `line` as it is by now: under the open menu its chat can have gone under the project itself
      (unpinned on the phone or in another window), which then stands for it. */
  const lineNow = () =>
    line !== null && menuProject !== null && projectButton(menuProject, line) ? line : null

  /** The project's own menu, in place of the one its line opened. */
  const openOptions = () => {
    const at = lineNow()
    const button = menuProject === null ? null : projectButton(menuProject, at)
    if (!button) return closeMenu(false)
    menuAnchor.current = button
    menuReturn.current = button
    setLine(at)
    setMenuDots(false)
    setMenu('project')
  }

  /** The chat's own button on the row a project's line stands on; none for the project's own row. */
  const rowOfLine = (button: HTMLElement | null) =>
    button?.closest('.yl-crow')?.querySelector<HTMLElement>('.yl-crow__main')

  const renameProject = () => {
    if (!projectMenuOf) return
    keepFocus.current = true
    startProjectRename(projectMenuOf.path, lineNow())
  }

  const lookProject = () => {
    if (!projectMenuOf) return
    keepFocus.current = true
    lookAnchor.current =
      projectButton(projectMenuOf.path, lineNow())?.querySelector<HTMLElement>(
        '.yl-cproj__icon, .f-where__icon',
      ) ?? null
    setLookFor(projectMenuOf.path)
  }

  const endProjectRename = (path: string, name: string | null, keys: boolean) => {
    if (projectEditing.current !== path) return
    projectEditing.current = null
    setRenamingProject(null)
    if (name) renamePlace(path, name)
    // Not after a press elsewhere: that has the focus now.
    if (keys) projectButton(path, line)?.focus({ preventScroll: true })
  }

  /* ---------- Renaming ---------- */

  const startRename = (id: string) => {
    editing.current = id
    setRenaming(id)
  }

  const shownChat = chats.find((chat) => chat.id === selected)
  const chosenChoices: Choice[] =
    menu === 'chosen'
      ? [
          {
            id: 'pin',
            label: acts.pin.on ? 'Pin' : 'Unpin',
            icon: <PinIcon pinned={!acts.pin.on} />,
          },
          ...(acts.read
            ? [
                {
                  id: 'read',
                  label: acts.read.mark === 'read' ? 'Mark as read' : 'Mark as unread',
                  icon: <UnreadIcon />,
                },
              ]
            : []),
          ...(acts.mute
            ? [
                {
                  id: 'mute',
                  label: acts.mute.on ? 'Mute' : 'Unmute',
                  icon: <BellIcon off={acts.mute.on} />,
                },
              ]
            : []),
          ...(toTop() ? [{ id: 'top', label: 'Move to top', icon: <ToTopIcon /> }] : []),
          ...(acts.wake.length ? [{ id: 'wake', label: 'Wake now', icon: <WakeIcon /> }] : []),
          ...(acts.archive
            ? [
                acts.archive.on
                  ? { id: 'archive', label: 'Archive', icon: <ArchiveIcon /> }
                  : { id: 'archive', label: 'Unarchive', icon: <UnarchiveIcon /> },
              ]
            : []),
          ...(allHere()?.chats.some((chat) => !chosenChats.includes(chat))
            ? [{ id: 'all', label: 'Select all', icon: <CheckDiscIcon size={14} /> }]
            : []),
        ]
      : []

  /** Asked for outside the list: the sidebar opens, and the chat's project with it. */
  const renameInSight = (chat: Chat) => {
    onReveal?.()
    const section = sections.find((one) => one.chats.some(({ id }) => id === chat.id))
    if (section && !pinned.includes(chat.id)) {
      if (view.collapsed.includes(section.key)) toggle('collapsed', section.key)
      if (section.kind === 'project') unfoldTo(folderOf(section.project.id))
    }
    startRename(chat.id)
  }

  const endRename = (title: string | null, { keys = false, scrolled = 0 } = {}) => {
    const id = editing.current
    if (!id) return
    editing.current = null
    slideBack.current = scrolled > 0.5 ? { id, by: scrolled } : null
    if (title && real.some((chat) => chat.id === id)) renameChat(id, title)
    else if (title) {
      setChats(({ chats, pinned }) => ({
        chats: chats.map((chat) => (chat.id === id ? { ...chat, title } : chat)),
        pinned,
      }))
    }
    setRenaming(null)
    // Not after a press elsewhere: that has the focus now.
    if (keys) refocus.current = id
  }

  // The row a name is written on can go meanwhile: its chat is unpinned, archived or deleted on the
  // phone or in another window. A field React takes away never says that it is over, so the renaming
  // would go on without one. Made anew in another list it goes on with what was written; with no
  // place left, that is kept, as when one goes elsewhere (NameField).
  useLayoutEffect(() => {
    const was = nameField.current
    const of =
      renamingProject !== null
        ? `project:${renamingProject}`
        : renamingFolder !== null
          ? `folder:${renamingFolder}`
          : renaming !== null
            ? `chat:${renaming}`
            : null
    const field =
      of === null
        ? null
        : list.current?.querySelector<HTMLInputElement>(
            renamingProject !== null || renamingFolder !== null
              ? '.f-where-name, .f-sidebar-rename'
              : '.yl-crow__input',
          )
    nameField.current = of !== null && field ? { of, field } : null
    if (!was || was.of !== of || was.field === field) return
    const { value, defaultValue, selectionStart, selectionEnd } = was.field
    const written = value === defaultValue ? null : value
    if (!field) {
      const name = (written && cleanName(written)) || null
      if (renamingProject !== null) endProjectRename(renamingProject, name, false)
      else if (renamingFolder !== null) endFolderRename(renamingFolder, name, false)
      else endRename(name)
    } else if (written !== null) {
      field.value = written
      field.setSelectionRange(selectionStart, selectionEnd)
    }
  })

  /** The place among the pinned ones a dragged chat would land in, counted without it. `middle`: that
      of the row that is held, wherever in it the pointer has it. */
  const landing = (x: number, y: number, from: number | null, middle: number): number | null => {
    const area = scroller.current?.getBoundingClientRect()
    if (!area || x < area.left - SLACK || x > area.right + SLACK) return null
    const box = pinsBox.current
    if (!box) {
      const field = dropField.current?.closest('.yl-acc')?.getBoundingClientRect()
      return field && field.height > 8 && y >= field.top - SLACK && y <= field.bottom + SLACK
        ? 0
        : null
    }
    const rect = box.getBoundingClientRect()
    if (y < rect.top - 28 - SLACK || y > rect.bottom + SLACK) return null
    // One of them: the place its middle is in, so it takes half a row's way to change it. By the
    // pointer, a row pressed in its lower half would be a place further down at once.
    if (from !== null)
      return Math.max(0, Math.min(pinned.length - 1, Math.floor((middle - rect.top) / TALL)))
    let at = 0
    for (let slot = 0; slot < pinned.length; slot++) if (y > rect.top + (slot + 0.5) * TALL) at++
    return at
  }

  const shiftOf = (index: number) => {
    if (!drag || drag.over === null) return 0
    const { from, over } = drag
    if (from === null) return index >= over ? TALL : 0
    if (index === from) return 0
    const without = index < from ? index : index - 1
    return ((without < over ? without : without + 1) - index) * TALL
  }

  const press = (e: ReactPointerEvent<HTMLButtonElement>, chat: Chat) => {
    if (e.button !== 0 || drag || renaming) return
    const row = e.currentTarget.closest<HTMLElement>('.yl-crow')
    if (!row) return
    const startX = e.clientX
    const startY = e.clientY
    const box = row.getBoundingClientRect()
    const from = pinned.includes(chat.id) ? pinned.indexOf(chat.id) : null
    // In the Projects view a chat also moves among its project's chats (those shown).
    const ids = projectChatsOf(chat)
    // A chosen one takes the others along.
    const others = chosen?.ids.has(chat.id)
      ? chosenChats.flatMap((one) => (one.id === chat.id ? [] : [one.id]))
      : []
    let slots: Held | null = null
    let current: Drag | null = null
    let pointer = { x: startX, y: startY }
    let frame = 0

    const measure = (): Held | null => {
      const group = ids && row.closest<HTMLElement>('.yl-chats__group--project')
      if (!ids || !group) return null
      const rows = [...group.querySelectorAll<HTMLElement>('.yl-crow')].filter(shownRow)
      return heldAmong(rows, row, (one) => one.dataset['flip']!.slice('chat:'.length))
    }

    /** The slot among the project's shown rows (counted without the held one), if the
        pointer is over them. */
    const placeAt = (x: number, y: number): number | null => {
      const area = scroller.current?.getBoundingClientRect()
      if (!slots || !area || x < area.left - SLACK || x > area.right + SLACK) return null
      return slotAt(slots, y - row.getBoundingClientRect().top, SLACK)
    }

    /** Opens the slot the held chat would land in: the rows after it make room. */
    const showPlace = (place: number | null) => {
      if (slots) showShifts(slots, place)
    }

    const clearPlace = () => {
      if (slots) clearShifts(slots)
    }
    const insideList = (x: number, y: number) => {
      const area = scroller.current?.getBoundingClientRect()
      return (
        !!area &&
        x >= area.left - SLACK &&
        x <= area.right + SLACK &&
        y >= area.top &&
        y <= area.bottom
      )
    }

    const landsAt = () =>
      landing(pointer.x, pointer.y, from, box.top + box.height / 2 + pointer.y - startY)

    const update = () => {
      if (!current) return
      const over = landsAt()
      const place = over === null ? placeAt(pointer.x, pointer.y) : null
      const inside = insideList(pointer.x, pointer.y)
      if (place !== current.place) showPlace(place)
      if (over !== current.over) {
        current = { ...current, over, place, inside }
        setDrag(current)
      } else current = { ...current, place, inside }
    }

    const scroll = () => {
      const area = scroller.current
      const rect = area?.getBoundingClientRect()
      if (area && rect) {
        const up = pointer.y - rect.top
        const down = rect.bottom - pointer.y
        const by = up < EDGE ? -(EDGE - up) / 3 : down < EDGE ? (EDGE - down) / 3 : 0
        if (by) {
          area.scrollTop += by
          update()
        }
      }
      frame = requestAnimationFrame(scroll)
    }

    const onMove = (ev: PointerEvent) => {
      pointer = { x: ev.clientX, y: ev.clientY }
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!current && Math.hypot(dx, dy) < DRAG_FROM) return
      if (!current) {
        slots = measure()
        frame = requestAnimationFrame(scroll)
        current = {
          id: chat.id,
          others,
          from,
          over: landsAt(),
          box,
          dx,
          dy,
          returning: false,
          place: null,
          inside: true,
        }
        setDrag(current)
        update()
        return
      }
      current = { ...current, dx, dy }
      const lifted = ghost.current
      if (lifted) {
        lifted.style.left = `${box.left + dx}px`
        lifted.style.top = `${box.top + dy}px`
      }
      update()
    }

    const stop = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onCancel)
      cancelAnimationFrame(frame)
    }

    const finish = (cancelled: boolean) => {
      stop()
      if (!current) return
      suppressClick.current = true
      window.setTimeout(() => (suppressClick.current = false), 0)
      const done = current
      current = null
      drop(done, cancelled, slots && ids ? { ids, slots, clear: clearPlace } : null)
    }

    const onUp = () => finish(false)
    // Escape, the window losing focus or the pointer taken away: everything goes back.
    const onCancel = () => finish(true)
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== 'Escape' || !current) return
      ev.preventDefault()
      ev.stopPropagation()
      finish(true)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onCancel)
  }

  const drop = (
    done: Drag,
    cancelled: boolean,
    among: { ids: string[]; slots: Held; clear: () => void } | null,
  ) => {
    const copy = ghost.current
    const place: Snapshot = copy
      ? new Map([[`chat:${done.id}`, { box: copy.getBoundingClientRect(), copy: stillCopy(copy) }]])
      : new Map()
    const chat = chats.find((one) => one.id === done.id)
    if (!cancelled && done.place != null && among && chat) {
      // The slot among the shown rows, as a place among all the project's chats.
      const { slots } = among
      const others = slots.ids.filter((_, i) => i !== slots.source)
      const rest = among.ids.filter((id) => id !== done.id)
      const to =
        done.place < others.length
          ? rest.indexOf(others[done.place]!)
          : rest.indexOf(others[others.length - 1]!) + 1
      if (to >= 0) {
        // The rows' places now, with the room they made, are where they glide from.
        const taken = list.current ? snapshot(list.current, place) : undefined
        among.clear()
        if (reorder(chat, among.ids, to, taken, done.others)) {
          setDrag(null)
          return
        }
      }
    }
    among?.clear()
    if (!cancelled && (done.over !== null || (done.from !== null && done.inside))) {
      const box = list.current
      if (box) {
        box.dataset['instant'] = ''
        window.setTimeout(() => delete box.dataset['instant'], 60)
      }
      const all = new Set([done.id, ...done.others])
      const ids = listedAmong(all).map((one) => one.id)
      if (done.over !== null) pinAll(ids, { at: done.over, held: done.id }, place)
      else
        unpinAll(
          ids.filter((id) => pinned.includes(id)),
          place,
        )
      // Chosen to be moved, and they were.
      if (done.others.length) endChoosing()
      setDrag(null)
      return
    }
    const row = list.current?.querySelector<HTMLElement>(`[data-flip="chat:${done.id}"]`)
    const back = row?.getBoundingClientRect()
    setDrag({ ...done, over: null, returning: true })
    if (!copy || !back || reducedMotion()) return setDrag(null)
    const end = () => setDrag(null)
    copy
      .animate([{ left: `${back.left}px`, top: `${back.top}px`, opacity: 0.6 }], {
        ...RETURN,
        fill: 'forwards',
      })
      .finished.then(end, end)
  }

  const onRowKey = (e: KeyboardEvent<HTMLButtonElement>, chat: Chat, pinAt?: number) => {
    if (e.key === 'F2') {
      e.preventDefault()
      startRename(chat.id)
      return
    }
    const primary = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
    if (e.key === ' ' && primary) {
      e.preventDefault()
      return choose(chat.id)
    }
    if (e.key.toLowerCase() === 'a' && primary) {
      e.preventDefault()
      return chooseAll(listOf(chat.id))
    }
    if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      e.preventDefault()
      return chooseStep(chat.id, e.key === 'ArrowUp' ? -1 : 1)
    }
    // With several chosen, Delete is for them (onChooseKey).
    if (deletes(e) && !choosing) {
      e.preventDefault()
      return void askDelete(chat.real ? [chat.id] : [])
    }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    const by = e.key === 'ArrowUp' ? -1 : 1
    if (pinAt === undefined) {
      // In its project (the Projects view): one place up or down, as a drag would.
      const ids = projectChatsOf(chat)
      if (!ids) return
      e.preventDefault()
      const to = ids.indexOf(chat.id) + by
      if (to < 0 || to >= ids.length) return
      refocus.current = chat.id
      // Past the project's first rows, behind its closed "Show more": that opens, so the
      // chat stays in sight and keeps the focus (rows of a closed fold aren't drawn).
      const key = `project:${chat.project}`
      if (to >= FIRST.project && chat.id !== selected && !view.more.includes(key))
        setView({ ...view, more: [...view.more, key] })
      reorder(chat, ids, to)
      return
    }
    e.preventDefault()
    const to = pinAt + by
    if (to < 0 || to >= pinned.length) return
    refocus.current = chat.id
    pin(chat.id, to)
  }

  /* ---------- Moving projects ---------- */

  /** The projects a project trades places with, as they're listed (its group's). */
  const projectIdsBeside = (project: Project) => {
    const group = orderGroupOf(project)
    if (!group) return null
    return projectSections.flatMap((one) =>
      orderGroupOf(one.project) === group ? [one.project.id] : [],
    )
  }

  /** Moves a project to `to` among its group (counted without it); every project keeps
      its place from then on. `taken`: where the rows glide from. */
  const moveProject = (project: Project, to: number, taken?: Snapshot) => {
    const ids = projectIdsBeside(project)
    if (!ids) return false
    const next = moveId(ids, project.id, to)
    if (next.every((id, index) => id === ids[index])) return false
    const group = new Set(ids)
    let at = 0
    // Those not listed now (their chats are all pinned) keep their place as well.
    const all = projects.flatMap((one) =>
      one === NO_FOLDER ? [] : [group.has(one.id) ? next[at++]! : one.id],
    )
    if (taken) flipFrom.current = taken
    else moving()
    setProjectOrder(all)
    saveProjectOrder(all)
    return true
  }

  const onProjectKey = (e: KeyboardEvent<HTMLButtonElement>, project: Project) => {
    if (e.key === 'F2' && placeOf(project.id)) {
      e.preventDefault()
      return startProjectRename(project.id)
    }
    if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      const key = `project:${project.id}`
      return chooseAll(sections.find((one) => one.key === key) ?? null)
    }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    const ids = projectIdsBeside(project)
    if (!ids) return
    e.preventDefault()
    const to = ids.indexOf(project.id) + (e.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= ids.length) return
    refocusHead.current = `project:${project.id}`
    moveProject(project, to)
  }

  const pressProject = (e: ReactPointerEvent<HTMLButtonElement>, project: Project) => {
    if (e.button !== 0 || drag || lifted || renamingProject) return
    const group = orderGroupOf(project)
    const node = e.currentTarget.closest<HTMLElement>('.yl-chats__group--project')
    const head = e.currentTarget.closest<HTMLElement>('.yl-cproj__row')
    if (!group || !node || !head) return
    const startX = e.clientX
    const startY = e.clientY
    const box = head.getBoundingClientRect()
    let slots: Held | null = null
    let current: (Lifted & { place: number | null }) | null = null
    let pointer = { x: startX, y: startY }
    let frame = 0
    const own = folderOf(project.id)
    /** The folder it would go into, null for the top; nothing where it is already, or outside. */
    let goes: Into | null = null

    /** One of the examples, or with no folder yet: nothing but its place among the others. */
    const files = filed.folders.length > 0 && placeOf(project.id) !== undefined

    const placeAt = (x: number, y: number): number | null => {
      const area = scroller.current?.getBoundingClientRect()
      if (!slots || !area || x < area.left - SLACK || x > area.right + SLACK) return null
      return slotAt(slots, y - node.getBoundingClientRect().top, SLACK)
    }

    const update = () => {
      if (!current) return
      const area = files ? scroller.current?.getBoundingClientRect() : undefined
      const { x, y } = pointer
      const inside =
        area &&
        x >= area.left - SLACK &&
        x <= area.right + SLACK &&
        y >= area.top &&
        y <= area.bottom
      const over = inside ? (overAt(scroller.current!, x, y)?.folder ?? null) : own
      const next = over === own ? null : { folder: over }
      if (next?.folder !== goes?.folder) {
        goes = next
        setInto(next)
      }
      if (!slots) return
      const place = goes ? null : placeAt(x, y)
      if (place !== current.place) showShifts(slots, place)
      current = { ...current, place }
    }

    const scroll = () => {
      const area = scroller.current
      const rect = area?.getBoundingClientRect()
      if (area && rect) {
        const up = pointer.y - rect.top
        const down = rect.bottom - pointer.y
        const by = up < EDGE ? -(EDGE - up) / 3 : down < EDGE ? (EDGE - down) / 3 : 0
        if (by) {
          area.scrollTop += by
          update()
        }
      }
      frame = requestAnimationFrame(scroll)
    }

    const onMove = (ev: PointerEvent) => {
      pointer = { x: ev.clientX, y: ev.clientY }
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!current && Math.hypot(dx, dy) < DRAG_FROM) return
      if (!current) {
        const rows = [
          ...(list.current?.querySelectorAll<HTMLElement>(
            `.yl-chats__group--project[data-order-group="${group}"]`,
          ) ?? []),
        ]
        slots = heldAmong(rows, node, (one) => one.dataset['project'] ?? '')
        if (!slots && !files) return stop()
        frame = requestAnimationFrame(scroll)
        current = { id: project.id, box, dx, dy, place: null }
        setLifted({ id: project.id, box, dx, dy })
        update()
        return
      }
      current = { ...current, dx, dy }
      const copy = liftedCopy.current
      if (copy) {
        copy.style.left = `${box.left + dx}px`
        copy.style.top = `${box.top + dy}px`
      }
      update()
    }

    const stop = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onCancel)
      cancelAnimationFrame(frame)
    }

    const finish = (cancelled: boolean) => {
      stop()
      const done = current
      const target = goes
      current = null
      goes = null
      setInto(null)
      if (!done) return
      suppressClick.current = true
      window.setTimeout(() => (suppressClick.current = false), 0)
      const copy = liftedCopy.current
      if (!cancelled && (target || done.place !== null)) {
        const place: Snapshot = copy
          ? new Map([
              [
                `project:${project.id}`,
                { box: copy.getBoundingClientRect(), copy: stillCopy(copy) },
              ],
            ])
          : new Map()
        const taken = list.current ? snapshot(list.current, place) : undefined
        if (slots) clearShifts(slots)
        if (target) {
          flipFrom.current = taken ?? null
          placeProjects([project.id], target.folder)
          return setLifted(null)
        }
        // The slot among the group's rows is the place among the group: they're all listed.
        if (moveProject(project, done.place!, taken)) return setLifted(null)
      }
      if (slots) clearShifts(slots)
      const back = head.getBoundingClientRect()
      if (!copy || reducedMotion()) return setLifted(null)
      const end = () => setLifted(null)
      copy
        .animate([{ left: `${back.left}px`, top: `${back.top}px`, opacity: 0.6 }], {
          ...RETURN,
          fill: 'forwards',
        })
        .finished.then(end, end)
    }

    const onUp = () => finish(false)
    const onCancel = () => finish(true)
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== 'Escape' || !current) return
      ev.preventDefault()
      ev.stopPropagation()
      finish(true)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onCancel)
  }

  /* ---------- Folders of projects ---------- */

  /** A folder's row, wherever it is by now. */
  const folderButton = (id: string) =>
    list.current?.querySelector<HTMLElement>(`[data-flip="folder:${CSS.escape(id)}"] .yl-cproj`)

  const openFolderMenu = (
    id: string,
    anchor: HTMLElement,
    point: { x: number; y: number } | null,
    fromKeys: boolean,
    dots = false,
  ) => {
    menuAnchor.current = anchor
    menuReturn.current = anchor
    setMenuPoint(point)
    setMenuFolder(id)
    setMenuDots(dots)
    setMenuKeys(fromKeys)
    setMenu('folder')
  }

  const startFolderRename = (id: string) => {
    folderEditing.current = id
    setRenamingFolder(id)
  }
  const endFolderRename = (id: string, name: string | null, keys: boolean) => {
    if (folderEditing.current !== id) return
    folderEditing.current = null
    setRenamingFolder(null)
    const next = name?.slice(0, LONGEST_NAME).trim()
    if (next) changeFolder(id, { name: next })
    if (keys) folderButton(id)?.focus({ preventScroll: true })
  }

  /** What is closed around a folder opens, and the folder itself. */
  const unfoldTo = (id: string | null) => {
    const keys = new Set(pathTo(foldersNow().folders, id).map((one) => `folder:${one.id}`))
    setViewState((was) => {
      if (!was.collapsed.some((one) => keys.has(one))) return was
      const next = { ...was, collapsed: was.collapsed.filter((one) => !keys.has(one)) }
      saveView(next)
      return next
    })
  }

  /** A new folder in this one or at the top, with these projects or this folder in it; its name is
      there to be typed. */
  const newFolder = (parent: string | null, projects: readonly string[] = [], folder?: string) => {
    keepFocus.current = true
    makeFolder({ name: newName(filed.folders, parent), parent }, projects, (id) => {
      moving()
      if (folder !== undefined) moveFolder(folder, id)
      unfoldTo(parent)
      startFolderRename(id)
    })
  }

  const moveTo = (into: string | null) => {
    if (!moved) return
    const at =
      'folder' in moved
        ? (filed.folders.find((one) => one.id === moved.folder)?.parent ?? null)
        : folderOf(moved.project)
    // The one with the tick: it stays where it stands among the others.
    if (into === at) return
    moving()
    if ('folder' in moved) moveFolder(moved.folder, into)
    else placeProjects([moved.project], into)
    unfoldTo(into)
  }

  const onFolderKey = (e: KeyboardEvent<HTMLButtonElement>, folder: ProjectFolder) => {
    if (e.key === 'F2') {
      e.preventDefault()
      return startFolderRename(folder.id)
    }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const parent = folder.parent ?? null
    const beside = foldersIn(filed.folders, parent).filter((one) => one !== folder)
    const at = foldersIn(filed.folders, parent).indexOf(folder)
    const to = at + (e.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to > beside.length) return
    moving()
    moveFolder(folder.id, parent, beside[to]?.id)
  }

  const pressFolder = (e: ReactPointerEvent<HTMLButtonElement>, folder: ProjectFolder) => {
    const head = e.currentTarget.closest<HTMLElement>('.f-folder__row')
    const area = scroller.current
    if (e.button !== 0 || drag || lifted || liftedFolder || renamingFolder || !head || !area) return
    const box = head.getBoundingClientRect()
    let goes: Target | null = null
    followPointer(e, {
      from: DRAG_FROM,
      edge: EDGE,
      area,
      start: () => setLiftedFolder({ id: folder.id, box, dx: 0, dy: 0 }),
      move: ({ x, y, dx, dy }) => {
        const copy = liftedCopy.current
        if (copy) {
          copy.style.left = `${box.left + dx}px`
          copy.style.top = `${box.top + dy}px`
        }
        const rect = area.getBoundingClientRect()
        const inside =
          x >= rect.left - SLACK && x <= rect.right + SLACK && y >= rect.top && y <= rect.bottom
        const next = inside ? targetOf(filed.folders, folder.id, overFolders(area, x, y)) : null
        if (
          next?.into === goes?.into &&
          next?.before === goes?.before &&
          next?.after === goes?.after
        )
          return
        goes = next
        setInto(
          next &&
            (next.after !== undefined
              ? { folder: null, after: next.after }
              : { folder: next.before === undefined ? next.into : null, before: next.before }),
        )
      },
      end: (cancelled) => {
        suppressClick.current = true
        window.setTimeout(() => (suppressClick.current = false), 0)
        setInto(null)
        setLiftedFolder(null)
        const copy = liftedCopy.current
        const key = `folder:${folder.id}`
        // Where nothing changes, it glides back from under the pointer as well.
        if (list.current)
          flipFrom.current = snapshot(
            list.current,
            copy
              ? new Map([[key, { box: copy.getBoundingClientRect(), copy: stillCopy(copy) }]])
              : undefined,
          )
        if (!cancelled && goes) moveFolder(folder.id, goes.into, goes.before)
      },
    })
  }

  const onContextMenu = (e: MouseEvent<HTMLButtonElement>, chat: Chat) => {
    e.preventDefault()
    const row = e.currentTarget.closest<HTMLElement>('.yl-crow')
    if (!row) return
    // One of several chosen: the menu is for all of them.
    if (chosenChats.length > 1 && chosen?.ids.has(chat.id)) {
      if (!asking)
        openChosenMenu(
          row,
          e.currentTarget,
          e.button !== 2,
          e.button === 2 ? { x: e.clientX, y: e.clientY } : null,
        )
      return
    }
    if (e.button === 2) {
      openChatMenu(chat, row, e.currentTarget, false, { x: e.clientX, y: e.clientY })
      return
    }
    const more = row.querySelector<HTMLElement>('.yl-crow__act[aria-haspopup]')
    openChatMenu(chat, more ?? row, e.currentTarget, true)
  }

  /**
   * All chats, one long windowed list: Arrow Up and Down, Home, End, Page Up and Page Down move
   * the focus between its rows (from any button of a row), also to a row not drawn yet; Enter
   * opens it and Shift+F10 opens its menu, as on every row. Tab still walks each row's buttons.
   */
  const onListKey = (e: KeyboardEvent<HTMLDivElement>, chats: readonly Chat[]) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return
    const target = e.target as HTMLElement
    if (target.matches('input, textarea, [contenteditable="true"]')) return
    const from = target.closest<HTMLElement>('.yl-crow')?.dataset['flip']
    const at = from ? chats.findIndex((chat) => `chat:${chat.id}` === from) : -1
    if (at < 0) return
    const view = scroller.current?.getBoundingClientRect().height ?? 0
    const page = Math.max(1, Math.floor(view / TALL) - 1)
    const to =
      e.key === 'ArrowUp'
        ? at - 1
        : e.key === 'ArrowDown'
          ? at + 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? chats.length - 1
              : e.key === 'PageUp'
                ? at - page
                : e.key === 'PageDown'
                  ? at + page
                  : null
    if (to === null) return
    e.preventDefault()
    const next = chats[Math.max(0, Math.min(chats.length - 1, to))]
    if (!next || next.id === chats[at]!.id) return
    setAim((was) => ({ id: next.id, n: (was?.n ?? 0) + 1 }))
  }

  /** The other lists (pinned, projects, snoozed, archived): the same keys walk every row that is
      drawn, a project's own included, across the lists. Alt and an arrow still moves a row. */
  const onListsKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const step = { ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity }[e.key]
    const target = e.target as HTMLElement
    if (step === undefined || target.matches('input, textarea, [contenteditable="true"]')) return
    const rows = [
      ...e.currentTarget.querySelectorAll<HTMLElement>('.yl-crow__main, .yl-cproj, .yl-cgroup'),
    ].filter(shownRow)
    const on = target.closest('.yl-crow')?.querySelector('.yl-crow__main') ?? target
    const at = rows.indexOf(on as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    const next = rows[Math.max(0, Math.min(rows.length - 1, at + step))]
    next?.focus({ preventScroll: true })
    next?.scrollIntoView({ block: 'nearest' })
  }

  // The chat that's up is in sight in the list: one opened elsewhere (Search, a tab, a
  // notification) could be hundreds of rows away, with nothing in the list that said where it is.
  // The row of its project or group stands for it while that is folded. A row you pressed is in
  // sight already.
  const revealed = useRef<string | null | undefined>(undefined)
  const revealing = useRef<(() => void) | null>(null)
  useEffect(() => {
    // A chat just sent is listed a moment after it came up.
    if (!known || revealed.current === selected || (selected && !shownChat)) return
    const first = revealed.current === undefined
    revealed.current = selected
    revealing.current?.()
    revealing.current = null
    const area = scroller.current
    if (!selected || !area) return
    const rowOf = (flip: string) =>
      area.querySelector<HTMLElement>(`[data-flip="${CSS.escape(flip)}"]`)
    const section = sections.find((one) => one.chats.some(({ id }) => id === selected))
    const rowNow = () => {
      const own = rowOf(`chat:${selected}`)
      if (own && shownRow(own)) return own
      const around =
        section?.kind === 'project'
          ? pathTo(filed.folders, folderOf(section.project.id)).map((one) => `folder:${one.id}`)
          : []
      // The innermost of them that is in sight: a folder of projects can be closed as well.
      return [...around, ...(section ? [section.key] : [])]
        .map(rowOf)
        .filter((one) => one && shownRow(one))
        .at(-1)
    }
    // With the sidebar closed nobody sees it glide: it is there when the sidebar opens.
    const atOnce = first || reducedMotion() || !!area.closest('[inert]')
    revealing.current = bringIntoView(area, rowNow, atOnce)
  }, [known, selected, !shownChat])

  // A folder just opened, or dropped again: its project comes into sight, wherever it stands.
  const shownProject = useRef(toShow.n)
  // One with no heading now is where its pinned chat is.
  const abovePin = pins.find((chat) => chat.project === toShow.id)
  const shownAs = sections.some((one) => one.key === `project:${toShow.id}`)
    ? `project:${toShow.id}`
    : abovePin
      ? `chat:${abovePin.id}`
      : null
  useEffect(() => {
    if (shownProject.current === toShow.n || !shownAs) return
    shownProject.current = toShow.n
    unfoldTo(folderOf(toShow.id))
    revealing.current?.()
    const area = scroller.current
    if (!area) return
    revealing.current = bringIntoView(
      area,
      () => area.querySelector<HTMLElement>(`[data-flip="${CSS.escape(shownAs)}"]`),
      reducedMotion() || !!area.closest('[inert]'),
    )
  }, [toShow, !shownAs])

  // A name is about to be written: its row comes into sight, also at the end of a long list.
  useEffect(() => {
    const area = scroller.current
    if (renamingFolder === null || !area) return
    revealing.current?.()
    revealing.current = bringIntoView(
      area,
      () => area.querySelector<HTMLElement>(`[data-flip="folder:${CSS.escape(renamingFolder)}"]`),
      reducedMotion() || !!area.closest('[inert]'),
    )
  }, [renamingFolder])

  // The row the keys went to is made by now (WindowedRows keeps it): focus it, then bring it
  // into view.
  useLayoutEffect(() => {
    if (!aim) return
    const main = scroller.current?.querySelector<HTMLElement>(
      `[data-flip="chat:${CSS.escape(aim.id)}"] .yl-crow__main`,
    )
    if (!main) return
    main.focus({ preventScroll: true })
    main.scrollIntoView({ block: 'nearest' })
  }, [aim])

  /** `tall`: it doesn't stand under its project, so it says it, and leads to it. */
  const row = (chat: Chat, tall: boolean, pinAt?: number): ReactNode => {
    const isPinned = pinAt !== undefined
    const project = tall ? projectOf.get(chat.project) : undefined
    const current = chat.id === selected
    const meta = rowAge(chat, view.sort, now)
    const at = rowTime(chat, view.sort)
    const menuOpen = menu === 'chat' && menuChat === chat.id
    const isRenaming = renaming === chat.id
    const isChosen = choosing && !!chosen?.ids.has(chat.id)
    const carried =
      drag && !drag.returning && (drag.id === chat.id || drag.others.includes(chat.id))
    return (
      <div
        key={chat.id}
        className="yl-crow"
        data-chosen={isChosen || undefined}
        data-flip={`chat:${chat.id}`}
        data-tall={tall || undefined}
        data-status={chat.status}
        data-current={current || undefined}
        data-menu={menuOpen || undefined}
        data-renaming={isRenaming || undefined}
        data-dragged={carried ? '' : undefined}
        style={isPinned && drag ? { translate: `0 ${shiftOf(pinAt)}px` } : undefined}
        onPointerEnter={() => chat.real && restOn(chat.id)}
        onPointerLeave={restOff}
      >
        <span className="yl-crow__field" aria-hidden />
        <button
          className="yl-crow__main"
          role={choosing ? 'checkbox' : undefined}
          aria-checked={choosing ? isChosen : undefined}
          aria-current={current ? 'page' : undefined}
          tabIndex={isRenaming ? -1 : undefined}
          aria-keyshortcuts={
            isPinned || (view.organize === 'project' && !isPutAway(chat))
              ? 'Alt+ArrowUp Alt+ArrowDown F2'
              : 'F2'
          }
          onFocus={() => chat.real && restOn(chat.id)}
          onBlur={restOff}
          onPointerDown={(e) => press(e, chat)}
          onClick={(e) => {
            if (suppressClick.current) return
            if (e.shiftKey) chooseTo(chat.id)
            else if (choosing || e.metaKey || e.ctrlKey) choose(chat.id)
            else open(chat)
          }}
          onDoubleClick={(e) => {
            if (!choosing && !e.shiftKey && !e.metaKey && !e.ctrlKey) startRename(chat.id)
          }}
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault()
          }}
          onAuxClick={(e) => {
            if (e.button === 1) open(chat, true)
          }}
          onContextMenu={(e) => onContextMenu(e, chat)}
          onKeyDown={(e) => onRowKey(e, chat, pinAt)}
        >
          <span className="yl-crow__mark" key={choosing ? 'tick' : chat.status}>
            {choosing ? (
              <span className="f-choose__tick" data-on={isChosen || undefined} aria-hidden>
                {isChosen && <CheckIcon size={12} />}
              </span>
            ) : (
              <Mark status={chat.status} id={chat.id} agent={chat.agent} />
            )}
            {SAID[chat.status] && <span className="yl-sr">{SAID[chat.status]}: </span>}
          </span>
          <span
            className="yl-crow__title"
            {...chatHint(chat.title, at === undefined ? '' : dayAndTime(at, now))}
          >
            <span className="yl-crow__text">{chat.title}</span>
          </span>
          <span className="yl-crow__end">
            <span className="yl-crow__room" aria-hidden />
            <span
              className="yl-crow__meta"
              data-mark={
                (choosing && !!SAID[chat.status] && chat.status !== 'stopped') || undefined
              }
            >
              {choosing && SAID[chat.status] && chat.status !== 'stopped' ? (
                // Its mark's place is the tick's now, and what it says counts for what is done.
                <Mark status={chat.status} id={chat.id} agent={chat.agent} />
              ) : chat.snoozed === undefined ? (
                meta
              ) : (
                <>
                  <span className="yl-sr">Snoozed until {backLong(chat.snoozed, now)}</span>
                  <span aria-hidden>{backShort(chat.snoozed, now)}</span>
                </>
              )}
            </span>
          </span>
        </button>
        {isRenaming && (
          <NameField
            className="yl-crow__input"
            label="Chat name"
            name={chat.title}
            onEnd={endRename}
          />
        )}
        {project && (
          <ProjectLine
            project={project}
            icon={glyphOf(project.id)}
            color={hueOf(project.id)}
            gone={placeOf(project.id)?.gone === true}
            open={menu === 'where' && line === chat.id}
            away={choosing}
            onPointerDown={(e) => press(e, chat)}
            onPress={(e) => {
              if (suppressClick.current) return
              if (!e.shiftKey && !e.metaKey && !e.ctrlKey)
                return openWhere(chat, e.currentTarget, e.detail === 0)
              // It can't be reached while several are chosen: the keys go on from its row.
              rowOfLine(e.currentTarget)?.focus({ preventScroll: true })
              if (e.shiftKey) chooseTo(chat.id)
              else choose(chat.id)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'F2' || !placeOf(project.id)) return
              e.preventDefault()
              startProjectRename(project.id, chat.id)
            }}
            onMiddle={() => open(chat, true)}
            onMenu={(e) => {
              e.preventDefault()
              if (!placeOf(project.id)) return openWhere(chat, e.currentTarget, e.button !== 2)
              const at = e.button === 2 ? { x: e.clientX, y: e.clientY } : null
              openProjectMenu(project.id, e.currentTarget, e.currentTarget, at, chat.id)
            }}
          />
        )}
        {project && renamingProject === project.id && line === chat.id && (
          <NameField
            className="f-where-name"
            label="Project name"
            name={project.name}
            onEnd={(name, { keys }) => endProjectRename(project.id, name, keys)}
          />
        )}
        <span className="yl-crow__actions" hidden={choosing}>
          <button
            className="yl-crow__act"
            aria-label={isPinned ? 'Unpin' : 'Pin'}
            aria-pressed={isPinned}
            onClick={() => (isPinned ? unpin(chat.id) : pin(chat.id))}
          >
            <PinIcon pinned={isPinned} />
          </button>
          <button
            className="yl-crow__act"
            aria-label="More"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            onClick={(e) => {
              if (menuOpen) return closeMenu(false)
              openChatMenu(chat, e.currentTarget, e.currentTarget, e.detail === 0)
            }}
          >
            <DotsIcon />
          </button>
        </span>
      </div>
    )
  }

  // Rows a windowed list always makes, wherever they are (WindowedRows).
  const madeAlways = [
    drag && `chat:${drag.id}`,
    menu === 'chat' && menuChat ? `chat:${menuChat}` : null,
    renaming && `chat:${renaming}`,
    aim && `chat:${aim.id}`,
    selected && `chat:${selected}`,
    line && `chat:${line}`,
  ]
  const rowsOf = (key: string, all: Chat[], first: number, tall: boolean) => {
    const { rows, hidden } = foldChats(all, first, selected, view.sort === 'updated', held)
    const more = view.more.includes(key)
    return (
      <>
        {rows.map((entry) =>
          Array.isArray(entry) ? (
            <div
              key={`fold:${entry[0]!.id}`}
              className="yl-acc"
              data-open={more || undefined}
              inert={!more}
            >
              <div className="yl-acc__inner">
                {/* Opened, a project's rest can be thousands of rows: only those near the
                    visible part are made (2,001 rows took 2.8 s to appear). */}
                <FoldedRows open={more}>
                  {() => (
                    <WindowedRows
                      items={entry}
                      flipOf={(chat) => `chat:${chat.id}`}
                      step={tall ? TALL : STEP}
                      scroller={scroller}
                      keep={madeAlways}
                    >
                      {(chat) => row(chat, tall)}
                    </WindowedRows>
                  )}
                </FoldedRows>
              </div>
            </div>
          ) : (
            row(entry, tall)
          ),
        )}
        {hidden > 0 && (
          <button
            className="yl-chats__more"
            data-flip={`more:${key}`}
            aria-expanded={more}
            onClick={() => toggle('more', key)}
          >
            <span>{more ? 'Show less' : `Show ${hidden} more`}</span>
            <ChevronIcon size={12} className="yl-chats__more-chevron" />
          </button>
        )}
      </>
    )
  }

  /* ---------- Projects, and the folders they are in ---------- */

  /** Everything about a project in the list: its row, and its chats under it. */
  const projectGroup = (section: ProjectSection): ReactNode => {
    const unfolded = !view.collapsed.includes(section.key)
    const menuOpen =
      line === null &&
      (menu === 'move'
        ? !!moved && 'project' in moved && moved.project === section.project.id
        : menu === 'project' && menuProject === section.project.id)
    const quiet = unfolded ? null : loudest(section.chats)
    // Folded away, those of it that are chosen are still counted, and say so.
    const picked =
      choosing && !unfolded ? section.chats.filter((one) => chosen?.ids.has(one.id)).length : 0
    return (
      <div
        key={section.key}
        className="yl-chats__group yl-chats__group--project"
        data-order-group={orderGroupOf(section.project) ?? undefined}
        data-project={section.project.id}
        data-dragged={lifted?.id === section.project.id || undefined}
      >
        <div className="yl-cproj__row" data-flip={section.key} data-menu={menuOpen || undefined}>
          <button
            className="yl-cproj"
            aria-expanded={unfolded}
            aria-keyshortcuts={
              projectGroupOf(section.project, places) ? 'Alt+ArrowUp Alt+ArrowDown F2' : undefined
            }
            onPointerDown={(e) => pressProject(e, section.project)}
            onKeyDown={(e) => onProjectKey(e, section.project)}
            onClick={() => {
              if (!suppressClick.current) toggle('collapsed', section.key)
            }}
            // The two clicks folded and unfolded it: it stands as it did.
            onDoubleClick={() => {
              if (placeOf(section.project.id)) startProjectRename(section.project.id)
            }}
            onContextMenu={(e) => {
              // A project the server keeps: its menu, which has the icon and
              // colour too (features/sidebar).
              if (placeOf(section.project.id)) {
                e.preventDefault()
                const at = e.button === 2 ? { x: e.clientX, y: e.clientY } : null
                openProjectMenu(section.project.id, e.currentTarget, e.currentTarget, at)
                return
              }
              // A folder's icon and colour (the user's ask); not No folder's, nor
              // an example's.
              if (!section.project.opened) return
              e.preventDefault()
              lookAnchor.current = e.currentTarget.querySelector('.yl-cproj__icon')
              setLookFor(section.project.id)
            }}
          >
            <span className="yl-cproj__icon">
              {section.project === NO_FOLDER ? (
                <NoFolderIcon />
              ) : (
                <ProjectIcon
                  id={glyphOf(section.project.id)}
                  className={colorClass(hueOf(section.project.id))}
                />
              )}
              <ChevronIcon className="yl-cproj__chevron" />
            </span>
            <span
              className="yl-cproj__name"
              // Its folder is gone as the server last looked: said on hover, with
              // the chat box's note in its chats (no new look on the row).
              {...(placeOf(section.project.id)?.gone
                ? { title: `${section.project.path} is gone (moved or deleted)` }
                : whenCut(section.project.name))}
            >
              {section.project.name}
            </span>
            {picked > 0 && (
              <span className="f-choose__n">
                {picked}
                <span className="yl-sr"> selected</span>
              </span>
            )}
            {quiet && picked === 0 && (
              <span className="yl-cproj__mark" key={quiet}>
                <Mark
                  status={quiet}
                  id={section.key}
                  agent={section.chats.find((one) => one.status === 'running')?.agent}
                />
                <span className="yl-sr">{SAID[quiet]}</span>
              </span>
            )}
            <span className="yl-cproj__room" aria-hidden />
          </button>
          {renamingProject === section.project.id && line === null && (
            <NameField
              className="f-sidebar-rename"
              label="Project name"
              name={section.project.name}
              onEnd={(name, { keys }) => endProjectRename(section.project.id, name, keys)}
            />
          )}
          {/* What a right-click on the row opens, for who looks for it. */}
          {placeOf(section.project.id) && (
            <button
              className={`yl-crow__act yl-cproj__more${renamingProject === section.project.id && line === null ? ' f-sidebar-away' : ''}`}
              aria-label={`Options for ${section.project.name}`}
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={(e) => {
                if (menuOpen) return closeMenu(false)
                openProjectDots(section.project.id, e.currentTarget, e.detail === 0)
              }}
            >
              <DotsIcon />
            </button>
          )}
          <button
            className={`yl-crow__act yl-cproj__new${renamingProject === section.project.id && line === null ? ' f-sidebar-away' : ''}`}
            aria-label={`New chat in ${section.project.name}`}
            onClick={(e) => onNewChat(section.project.id, e.metaKey || e.ctrlKey)}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault()
            }}
            onAuxClick={(e) => {
              if (e.button === 1) onNewChat(section.project.id, true)
            }}
          >
            <PlusIcon size={14} />
          </button>
        </div>
        <div className="yl-acc" data-open={unfolded || undefined} inert={!unfolded}>
          <div className="yl-acc__inner">
            <FoldedRows open={unfolded}>
              {() =>
                section.chats.length ? (
                  rowsOf(section.key, section.chats, FIRST.project, false)
                ) : (
                  <div className="yl-chats__empty">
                    {emptyWords(chats.filter((one) => one.project === section.project.id))}
                  </div>
                )
              }
            </FoldedRows>
          </div>
        </div>
      </div>
    )
  }

  const level = (parent: string | null): ReactNode[] =>
    standingIn(parent).map((one) => ('kind' in one ? projectGroup(one) : folderGroup(one)))

  const folderGroup = (folder: ProjectFolder): ReactNode => {
    const key = `folder:${folder.id}`
    const unfolded = !view.collapsed.includes(key)
    const inside = unfolded ? [] : chatsInside(folder.id)
    const quiet = loudest(inside)
    const picked = choosing ? inside.filter((one) => chosen?.ids.has(one.id)).length : 0
    const isRenaming = renamingFolder === folder.id
    const menuOpen =
      menu === 'move'
        ? !!moved && 'folder' in moved && moved.folder === folder.id
        : menu === 'folder' && menuFolder === folder.id
    // A project whose chats are all pinned or put away has no row, and is in there all the same.
    const unseen =
      standingIn(folder.id).length > 0
        ? null
        : chats.filter((one) => folderOf(one.project) === folder.id)
    return (
      <div
        key={key}
        className="yl-chats__group f-folder"
        data-folder={folder.id}
        data-dragged={liftedFolder?.id === folder.id || undefined}
        data-into={into?.folder === folder.id || dropFolder === folder.id || undefined}
        data-before={into?.before === folder.id || undefined}
        data-after={into?.after === folder.id || undefined}
      >
        <div
          className="yl-cproj__row f-folder__row"
          data-flip={key}
          data-menu={menuOpen || undefined}
        >
          <button
            className="yl-cproj"
            aria-expanded={unfolded}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown F2"
            onPointerDown={(e) => pressFolder(e, folder)}
            onKeyDown={(e) => onFolderKey(e, folder)}
            onClick={() => {
              if (!suppressClick.current) toggle('collapsed', key)
            }}
            // The two clicks folded and unfolded it: it stands as it did.
            onDoubleClick={() => startFolderRename(folder.id)}
            onContextMenu={(e) => {
              e.preventDefault()
              const at = e.button === 2 ? { x: e.clientX, y: e.clientY } : null
              openFolderMenu(folder.id, e.currentTarget, at, at === null)
            }}
          >
            <span className="yl-cproj__icon">
              <FolderGlyph folder={folder} />
              <ChevronIcon className="yl-cproj__chevron" />
            </span>
            <span className="yl-cproj__name" {...whenCut(folder.name)}>
              {folder.name}
            </span>
            {picked > 0 && (
              <span className="f-choose__n">
                {picked}
                <span className="yl-sr"> selected</span>
              </span>
            )}
            {quiet && picked === 0 && (
              <span className="yl-cproj__mark" key={quiet}>
                <Mark
                  status={quiet}
                  id={key}
                  agent={inside.find((one) => one.status === 'running')?.agent}
                />
                <span className="yl-sr">{SAID[quiet]}</span>
              </span>
            )}
            <span className="yl-cproj__room" aria-hidden />
          </button>
          {isRenaming && (
            <NameField
              className="f-sidebar-rename"
              label="Folder name"
              name={folder.name}
              onEnd={(name, { keys }) => endFolderRename(folder.id, name, keys)}
            />
          )}
          <button
            className={`yl-crow__act yl-cproj__more f-folder__more${isRenaming ? ' f-sidebar-away' : ''}`}
            aria-label={`Options for ${folder.name}`}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            onClick={(e) => {
              if (menuOpen) return closeMenu(false)
              openFolderMenu(folder.id, e.currentTarget, null, e.detail === 0, true)
            }}
          >
            <DotsIcon />
          </button>
        </div>
        <div className="yl-acc" data-open={unfolded || undefined} inert={!unfolded}>
          <div className="yl-acc__inner f-folder__in">
            <FoldedRows open={unfolded}>
              {() =>
                unseen ? (
                  <div className="yl-chats__empty">
                    {unseen.length ? emptyWords(unseen) : 'Drag projects here'}
                  </div>
                ) : (
                  level(folder.id)
                )
              }
            </FoldedRows>
          </div>
        </div>
      </div>
    )
  }

  const pinsRoom = drag && drag.from === null && drag.over !== null ? TALL : 0

  return (
    <>
      <nav
        ref={scroller}
        className="yl-chats"
        aria-label="Chats"
        data-choosing={choosing || undefined}
        onKeyDown={onChooseKey}
        onPointerMove={stir}
        onPointerDown={stir}
        onPointerLeave={leave}
        onWheel={stir}
        onKeyDownCapture={stir}
      >
        <div
          ref={list}
          className="yl-chats__list"
          data-dragging={drag || lifted || liftedFolder ? '' : undefined}
          data-out={(into && into.folder === null && !into.before && !into.after) || undefined}
          onKeyDown={onListsKey}
        >
          <div
            className="yl-acc yl-chats__dropwrap"
            data-open={drag && !drag.returning && pins.length === 0 ? '' : undefined}
            inert
          >
            <div className="yl-acc__inner">
              <div
                ref={dropField}
                className="yl-chats__drop"
                data-over={drag?.over != null && pins.length === 0 ? '' : undefined}
              >
                <PinIcon pinned={drag?.over != null} />
                Drop to pin
              </div>
            </div>
          </div>

          {pins.length > 0 && (
            <section className="yl-chats__section">
              <h2
                className="yl-chats__head"
                data-flip="head:pinned"
                data-over={drag?.over != null || undefined}
              >
                Pinned
              </h2>
              <div ref={pinsBox} className="yl-chats__pins" style={{ paddingBottom: pinsRoom }}>
                {pins.map((chat, index) => row(chat, true, index))}
              </div>
            </section>
          )}

          <section className="yl-chats__section">
            <h2 className="yl-chats__head" data-flip="head:chats">
              <button
                ref={organizeButton}
                className="yl-chats__organize"
                aria-label={`Organize chats: ${label}`}
                aria-haspopup="dialog"
                aria-expanded={menu === 'organize'}
                onClick={(e) => openOrganize(e.detail === 0)}
              >
                <SwapText text={label} />
                <ChevronIcon size={12} className="yl-chats__chevron" />
              </button>
            </h2>
            {/* An empty project says so itself. */}
            {chats.length === 0 && known && sections.length === 0 && (
              <div className="yl-chats__empty yl-chats__empty--none">No chats yet</div>
            )}
            {view.organize === 'project' && level(null)}
            {sections.map((section) => {
              if (section.kind === 'project') return null
              if (section.kind === 'group') {
                const unfolded = !view.collapsed.includes(section.key)
                return (
                  <div key={section.key} className="yl-chats__group yl-chats__group--label">
                    <button
                      className="yl-cgroup"
                      data-flip={section.key}
                      aria-expanded={unfolded}
                      onClick={() => toggle('collapsed', section.key)}
                    >
                      <span className="yl-cgroup__icon">
                        <ChevronIcon className="yl-cgroup__chevron" />
                      </span>
                      <span className="yl-cgroup__name">{section.label}</span>
                      <Count n={section.chats.length} />
                    </button>
                    <div className="yl-acc" data-open={unfolded || undefined} inert={!unfolded}>
                      <div className="yl-acc__inner">
                        <FoldedRows open={unfolded}>
                          {() => rowsOf(section.key, section.chats, FIRST.group, true)}
                        </FoldedRows>
                      </div>
                    </div>
                  </div>
                )
              }
              // One long list (All chats): only the rows near the visible part are made.
              return (
                <div
                  key={section.key}
                  className="yl-chats__group"
                  onKeyDown={(e) => onListKey(e, section.chats)}
                >
                  <WindowedRows
                    items={section.chats}
                    flipOf={(chat) => `chat:${chat.id}`}
                    step={TALL}
                    scroller={scroller}
                    keep={madeAlways}
                    places={windowPlaces}
                  >
                    {(chat) => row(chat, true)}
                  </WindowedRows>
                </div>
              )
            })}
          </section>

          {/* Snoozed, before Archived and like it: each row says when it comes back. */}
          {snoozed.length > 0 && (
            <section className="yl-chats__section" aria-label="Snoozed">
              <div className="yl-chats__group yl-chats__group--label">
                <button
                  className="yl-cgroup"
                  data-flip="snoozed"
                  aria-expanded={snoozedShown}
                  onClick={() => setSnoozedOpen(!snoozedShown)}
                >
                  <span className="yl-cgroup__icon">
                    <ChevronIcon className="yl-cgroup__chevron" />
                  </span>
                  <span className="yl-cgroup__name">Snoozed</span>
                  <Count n={snoozed.length} />
                </button>
                <div className="yl-acc" data-open={snoozedShown || undefined} inert={!snoozedShown}>
                  <div className="yl-acc__inner">
                    <FoldedRows open={snoozedShown}>
                      {() => rowsOf('snoozed', snoozed, FIRST.group, true)}
                    </FoldedRows>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Archived, at the end: a group like Activity's, folded until you open it (the
            chat you're on is never folded away). */}
          {archived.length > 0 && (
            <section className="yl-chats__section" aria-label="Archived">
              <div className="yl-chats__group yl-chats__group--label">
                <button
                  className="yl-cgroup"
                  data-flip="archived"
                  aria-expanded={archivedShown}
                  onClick={() => setArchivedOpen(!archivedShown)}
                >
                  <span className="yl-cgroup__icon">
                    <ChevronIcon className="yl-cgroup__chevron" />
                  </span>
                  <span className="yl-cgroup__name">Archived</span>
                  <Count n={archived.length} />
                </button>
                <div
                  className="yl-acc"
                  data-open={archivedShown || undefined}
                  inert={!archivedShown}
                >
                  <div className="yl-acc__inner">
                    <FoldedRows open={archivedShown}>
                      {() => rowsOf('archived', archived, FIRST.group, true)}
                    </FoldedRows>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>

        <ChoiceMenu
          open={menu === 'organize'}
          fromKeys={menuKeys}
          anchor={organizeButton}
          label="Organize chats"
          width={248}
          twoLine
          iconMid={HEAD_ICON}
          choices={ORGANIZE}
          value={view.organize}
          actions={[
            {
              id: 'sort',
              label: 'Sort by',
              icon: <SortIcon />,
              options: [
                { id: 'updated', label: 'Last activity' },
                { id: 'created', label: 'Created' },
              ],
              value: view.sort,
              onChange: (id) => resort(id as Sort),
            },
            ...(filed.available && view.organize === 'project'
              ? [
                  {
                    id: 'folder',
                    label: 'New folder',
                    icon: <FoldersIcon />,
                    onSelect: () => {
                      newFolder(null)
                      closeMenu(false)
                    },
                  },
                ]
              : []),
          ]}
          onPick={(id) => reorganize(id as Organize)}
          onClose={closeMenu}
        />
        <ChoiceMenu
          open={menu === 'chat'}
          fromKeys={menuKeys}
          anchor={menuAnchor}
          label="Chat"
          width={200}
          iconMid={MORE_ICON}
          point={menuPoint}
          choices={chatChoices}
          value=""
          actions={
            menuOf?.real
              ? [
                  // TasteCode's: a new chat in another project that knows this one (features/carry).
                  ...(carryable
                    ? [
                        {
                          id: 'carry',
                          label: 'Continue in project…',
                          icon: <ForkIcon />,
                          onSelect: () => {
                            setCarryPlaces(
                              allProjects(opened).filter((one) => one.id !== menuOf.project),
                            )
                            setMenu('carry')
                          },
                        },
                      ]
                    : []),
                  ...(archivable(menuOf, pinned.includes(menuOf.id))
                    ? [
                        {
                          id: 'snooze',
                          label: 'Snooze',
                          icon: <SnoozeIcon />,
                          options: snoozeTimes(now),
                          onChange: (time: string) => snooze(menuOf.id, time),
                        },
                      ]
                    : []),
                  {
                    id: 'delete',
                    label: 'Delete chat',
                    icon: <TrashIcon />,
                    confirm: discard.confirm ?? {
                      detail: `Its messages go from ${PRODUCT_NAME}. The files it changed stay as they are.`,
                      verb: 'Delete',
                    },
                    onSelect: () => {
                      const id = menuOf.id
                      discard.guard((lost) => {
                        setMenu(null)
                        remove([id], lost ? [id] : [])
                      })
                    },
                  },
                ]
              : []
          }
          onPick={pickForChat}
          onClose={closeMenu}
        />
        {/* TasteCode's: the chat that's up, in the Mac's menu bar. */}
        <ChatMenu
          chat={shownChat}
          pinned={!!shownChat && pinned.includes(shownChat.id)}
          places={
            shownChat ? allProjects(opened).filter((one) => one.id !== shownChat.project) : []
          }
          act={{
            rename: () => shownChat && renameInSight(shownChat),
            pin: () => shownChat && doForChat('pin', shownChat),
            read: () => shownChat && doForChat('read', shownChat),
            mute: () => shownChat && doForChat('mute', shownChat),
            wake: () => shownChat && doForChat('wake', shownChat),
            copy: () => shownChat && doForChat('markdown', shownChat),
            archive: () => shownChat && doForChat('archive', shownChat),
            snooze: (time) => shownChat && snooze(shownChat.id, time),
            carry: (project) => {
              if (!shownChat) return
              carryOn(shownChat.id)
              onNewChat(project)
            },
          }}
          onDelete={(id, lost) => remove([id], lost ? [id] : [])}
        />
        <ChoiceMenu
          open={menu === 'chosen'}
          fromKeys={menuKeys}
          anchor={menuAnchor}
          label="Selected chats"
          width={200}
          iconMid={MORE_ICON}
          point={menuPoint}
          choices={chosenChoices}
          value=""
          actions={
            menu === 'chosen'
              ? [
                  ...(acts.snooze.length
                    ? [
                        {
                          id: 'snooze',
                          label: 'Snooze',
                          icon: <SnoozeIcon />,
                          options: snoozeTimes(now),
                          onChange: (time: string) => doForChosen('snooze', time),
                        },
                      ]
                    : []),
                  ...(acts.remove.length
                    ? [
                        {
                          id: 'delete',
                          label:
                            acts.remove.length === 1
                              ? 'Delete chat'
                              : `Delete ${acts.remove.length} chats`,
                          icon: <TrashIcon />,
                          onSelect: () => doForChosen('remove'),
                        },
                      ]
                    : []),
                ]
              : []
          }
          onPick={(choice) => doForChosen(choice)}
          onClose={closeMenu}
        />
        <CarryMenu
          open={menu === 'carry'}
          places={carryPlaces}
          anchor={menuAnchor}
          point={menuPoint}
          fromKeys={menuKeys}
          onPick={(project) => {
            if (!menuOf) return
            keepFocus.current = true
            carryOn(menuOf.id)
            onNewChat(project)
          }}
          onClose={closeMenu}
        />
        <WhereMenu
          open={menu === 'where'}
          project={menuProject === null ? undefined : projectOf.get(menuProject)}
          place={projectMenuOf}
          others={whereChoices}
          selected={selected}
          anchor={menuAnchor}
          fromKeys={menuKeys}
          onNew={(project) => {
            keepFocus.current = true
            onNewChat(project)
          }}
          onOpen={(id) => {
            const chat = chats.find((one) => one.id === id)
            if (chat) open(chat)
          }}
          onMore={openOptions}
          onClose={closeMenu}
        />
        <ProjectMenu
          open={menu === 'project'}
          place={projectMenuOf}
          chats={projectChats}
          look={{
            icon: projectMenuOf && glyphOf(projectMenuOf.path),
            color: projectMenuOf && hueOf(projectMenuOf.path),
          }}
          anchor={menuAnchor}
          point={menuPoint}
          fromKeys={menuKeys}
          iconMid={line !== null ? LINE_ICON : menuDots ? MORE_ICON : undefined}
          onRename={renameProject}
          onLook={lookProject}
          onMove={() => moving()}
          onChoose={() => {
            if (!projectMenuOf) return
            menuReturn.current = rowOfLine(menuReturn.current) ?? menuReturn.current
            startChoosing(null, projectMenuOf.path)
          }}
          onDelete={remove}
          onGone={onGone}
          // Where projects have no rows there are no folders to see either.
          onFolder={
            view.organize === 'project'
              ? () => {
                  if (!projectMenuOf) return
                  setMoved({ project: projectMenuOf.path })
                  setMenu('move')
                }
              : undefined
          }
          onClose={closeMenu}
        />
        <FolderMenu
          open={menu === 'folder'}
          folder={filed.folders.find((one) => one.id === menuFolder)}
          anchor={menuAnchor}
          point={menuPoint}
          fromKeys={menuKeys}
          iconMid={menuDots ? MORE_ICON : undefined}
          onRename={() => {
            keepFocus.current = true
            if (menuFolder) startFolderRename(menuFolder)
          }}
          onLook={() => {
            if (!menuFolder) return
            keepFocus.current = true
            lookAnchor.current =
              folderButton(menuFolder)?.querySelector<HTMLElement>('.yl-cproj__icon') ?? null
            setLookForFolder(menuFolder)
          }}
          onNewProject={() => menuFolder && openNewProject(undefined, menuFolder)}
          onNew={() => newFolder(menuFolder)}
          onMoveTo={() => {
            if (!menuFolder) return
            setMoved({ folder: menuFolder })
            setMenu('move')
          }}
          onMove={() => moving()}
          onClose={closeMenu}
        />
        <MoveMenu
          open={menu === 'move'}
          moved={moved}
          anchor={menuAnchor}
          point={menuPoint}
          fromKeys={menuKeys}
          iconMid={menuDots ? MORE_ICON : undefined}
          onPick={(id) => moveTo(id || null)}
          onNew={() => {
            refocusHead.current = null
            if (!moved) return
            if ('project' in moved) newFolder(folderOf(moved.project), [moved.project])
            else {
              const own = filed.folders.find((one) => one.id === moved.folder)
              newFolder(own?.parent ?? null, [], moved.folder)
            }
            // Closed already: nothing is left that would give the focus back.
            keepFocus.current = false
          }}
          onClose={closeMenu}
        />
        <IconMenu
          open={!!lookForFolder}
          anchor={lookAnchor}
          icon={filed.folders.find((one) => one.id === lookForFolder)?.icon ?? 'folder'}
          plain={<FoldersIcon />}
          color={filed.folders.find((one) => one.id === lookForFolder)?.color ?? ''}
          onIcon={(icon) => lookForFolder && changeFolder(lookForFolder, { icon })}
          onColor={(color) => lookForFolder && changeFolder(lookForFolder, { color })}
          onClose={(returnFocus) => {
            setLookForFolder(null)
            if (returnFocus) lookAnchor.current?.closest('button')?.focus({ preventScroll: true })
          }}
        />
        <IconMenu
          open={!!lookFor}
          anchor={lookAnchor}
          icon={(lookFor && glyphOf(lookFor)) || 'folder'}
          color={(lookFor && hueOf(lookFor)) || ''}
          onIcon={(icon) => lookFor && void setProjectLook(lookFor, { icon })}
          onColor={(color) => lookFor && void setProjectLook(lookFor, { color })}
          onClose={(returnFocus) => {
            setLookFor(null)
            if (returnFocus) lookAnchor.current?.closest('button')?.focus({ preventScroll: true })
          }}
        />

        {liftedFolder &&
          host &&
          createPortal(
            <div
              ref={liftedCopy}
              className="yl-chats__ghost"
              aria-hidden
              style={{
                left: liftedFolder.box.left + liftedFolder.dx,
                top: liftedFolder.box.top + liftedFolder.dy,
                width: liftedFolder.box.width,
              }}
            >
              {filed.folders
                .filter((one) => one.id === liftedFolder.id)
                .map((one) => (
                  <Fragment key={one.id}>
                    <span className="yl-cproj__icon">
                      <FolderGlyph folder={one} />
                    </span>
                    <span className="yl-crow__title">{one.name}</span>
                  </Fragment>
                ))}
            </div>,
            host,
          )}
        {lifted &&
          host &&
          createPortal(
            <div
              ref={liftedCopy}
              className="yl-chats__ghost"
              aria-hidden
              style={{
                left: lifted.box.left + lifted.dx,
                top: lifted.box.top + lifted.dy,
                width: lifted.box.width,
              }}
            >
              <span className="yl-cproj__icon">
                <ProjectIcon id={glyphOf(lifted.id)} className={colorClass(hueOf(lifted.id))} />
              </span>
              <span className="yl-crow__title">
                {sections.flatMap((one) =>
                  one.kind === 'project' && one.project.id === lifted.id ? [one.project.name] : [],
                )[0] ?? ''}
              </span>
            </div>,
            host,
          )}
        {drag &&
          dragged &&
          host &&
          createPortal(
            <div
              ref={ghost}
              className="yl-chats__ghost"
              data-several={drag.others.length ? '' : undefined}
              data-tall={draggedFrom ? '' : undefined}
              aria-hidden
              style={{
                left: drag.box.left + drag.dx,
                top: drag.box.top + drag.dy,
                width: drag.box.width,
              }}
            >
              <span className="yl-crow__mark">
                <Mark status={dragged.status} id={dragged.id} agent={dragged.agent} />
              </span>
              <span className="yl-crow__title">{dragged.title}</span>
              {drag.others.length > 0 && (
                <span className="f-choose__n">{drag.others.length + 1}</span>
              )}
              {draggedFrom && (
                <span className="f-where">
                  <ProjectName
                    project={draggedFrom}
                    icon={glyphOf(draggedFrom.id)}
                    color={hueOf(draggedFrom.id)}
                  />
                </span>
              )}
            </div>,
            host,
          )}
      </nav>
      <SelectBar
        open={choosing}
        count={chosenChats.length}
        acts={acts}
        asking={asking}
        menuOpen={menu === 'chosen' && menuPoint === null}
        onAct={doForChosen}
        onAll={() => chooseAll(allHere())}
        onMenu={(button, fromKeys) => openChosenMenu(button, button, fromKeys)}
        onYes={() => asking && removeNow(asking.ids, asking.discard)}
        onNo={dontDelete}
        onEnd={() => {
          const from = keyboardHere() ? (range.current.from ?? selected) : null
          endChoosing()
          refocus.current = from
        }}
        onKeyDown={onChooseKey}
      />
    </>
  )
}
