/**
 * The sidebar's chats, under the modules: Pinned first (in your order), then the rest,
 * organized the way you pick from the heading's menu: Projects (each a folder that folds,
 * its first four chats and the rest folded under "Show N more"), Activity (Needs you, Running, Ready, Earlier),
 * Timeline (Today, Yesterday, Previous 7 days, Earlier) or All chats (one list); newest
 * first by last activity or by when they were made. The heading names the organizing and
 * is its menu's button; the name swaps letter by letter. The sort is a small dropdown in that
 * menu's tray.
 *
 * A row is built like a module row: the chat's state in the icon column (a spinner while
 * it runs, a ringed dot when it needs you, a dot when it's finished and new, a cut-out
 * disc when it failed, nothing when it's quiet), its title, and at the end how long ago.
 * Under the pointer the end gives way to a pin and a ⋯ menu (Pin, Rename, Mark as read or
 * unread), hung from the ⋯ with its icons under it, opening to the right over the card
 * (right-click opens it at the pointer), the title's faded edge drawing back to make room.
 *
 * Everything moves smoothly: changing the organizing or the sort, pinning, a chat's state
 * changing, rows glide from where they were to where they now are, new ones fade in one
 * after another, gone ones fade where they were (flip.ts). Projects and "Show more" open
 * and fold in place. A chat drags (a lifted copy follows the pointer) into Pinned, where
 * the pins part to make room, or out of it to unpin; with nothing pinned a dashed field
 * opens at the top to drop on. Pins reorder by dragging or ⌥↑ / ⌥↓, F2 renames.
 *
 * Opening a finished chat reads it, but it stays where it's listed (Ready, under
 * Activity) until you move on, so it doesn't leave from under the pointer.
 *
 * The chats are placeholders (chats.ts) until the host runs agent sessions. Styles:
 * desktop.css (.yl-chats, .yl-crow, .yl-cproj).
 */
import {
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
  deleteChat,
  markChat,
  renameChat,
  useChats,
  useChatsKnown,
} from './chat/store'
import { ChoiceMenu, type Choice } from './ChoiceMenu'
import {
  ago,
  FIRST,
  listed,
  loadChats,
  loadView,
  organize,
  pinsOf,
  projectsOf,
  runningLook,
  saveChats,
  saveView,
  timeOf,
  type Chat,
  type ChatStatus,
  type Hold,
  type Organize,
  type Sort,
  type View,
} from './chats'
import { play, snapshot, stillCopy, type Snapshot } from './flip'
import { host } from './host'
import { IconMenu } from './IconMenu'
import {
  ActivityIcon,
  FailedIcon,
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
import { reducedMotion } from './pages/motion'
import { setProjectLook, useWorkspace } from './workspace'
import { ChevronIcon, DotsIcon, FolderIcon, ProjectIcon, SortIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { NO_FOLDER } from './places'
import { colorClass } from './projectLook'
import { ArchiveIcon, RemoveFolderIcon, UnarchiveIcon } from './features/sidebar/icons'
import {
  archiveChat,
  pinChat,
  pinPlace,
  placed,
  removePlace,
  renamePlace,
  shelved,
  usePlaces,
  useWishes,
} from './features/sidebar/store'
import { deleteChatsDetail, removeDetail } from './features/sidebar/words'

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

/** What a state is called, for screen readers (the marks have no text). */
const SAID: Record<ChatStatus, string> = {
  idle: '',
  running: 'Running',
  waiting: 'Needs you',
  failed: 'Failed',
  ready: 'New',
}

/** The example chats are a plain browser's, where there's no host to list real ones. */
const EXAMPLES = !host.available

/** One row's step: its 28px and the 2px gap above it. */
const STEP = 30
/** How far the pointer moves before a press becomes a drag. */
const DRAG_FROM = 4
/** How far outside Pinned (or the drop field) a drop still lands there. */
const SLACK = 12
/** How close to the list's top or bottom a drag scrolls it. */
const EDGE = 28
/** From the organize button's left edge to the middle of the rows' icon column (a row's
    padding and half a 16px icon, less the 4px the button starts before the row): the
    organize menu's icons line up under it. */
const HEAD_ICON = 10 + 8 - 4
/** The middle of a row's 22px ⋯ button: a chat's menu hangs with its icons under it,
    opening to the right, over the card. */
const MORE_ICON = 11
/** From a project row's left edge to the middle of its icon: its menu's icons under it. */
const PROJECT_ICON = 10 + 8
const RETURN = { duration: 200, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

/** A drag in progress. */
type Drag = {
  id: string
  /** Its place in Pinned, if it's pinned. */
  from: number | null
  /** Where it would land in Pinned, or null: outside it. */
  over: number | null
  /** The row's place when it was picked up, and how far the pointer has taken it. */
  box: DOMRect
  dx: number
  dy: number
  /** Let go elsewhere: sliding back to its row. */
  returning: boolean
}

/** A chat's state, drawn small in the icon column. `id`: whose it is (a chat, or a folded
    project), which picks its running mark. */
function Mark({ status, id }: { status: ChatStatus | null; id: string }) {
  if (status === 'running') return <RunningIcon {...runningLook(id)} />
  if (status === 'failed') return <FailedIcon />
  if (status === 'waiting') return <WaitingIcon />
  if (status === 'ready') return <span className="yl-dot" />
  return null
}

/** What a folded project shows at its end: the state that most wants you, if any. */
function loudest(chats: Chat[]): ChatStatus | null {
  const has = (...states: ChatStatus[]) => chats.some((chat) => states.includes(chat.status))
  if (has('waiting', 'failed')) return 'waiting'
  if (has('running')) return 'running'
  if (has('ready')) return 'ready'
  return null
}

/** A group's count: it rolls up as it grows and down as it shrinks. */
function Count({ n }: { n: number }) {
  const [last, setLast] = useState(n)
  const [dir, setDir] = useState<1 | -1>(1)
  if (n !== last) {
    setLast(n)
    setDir(n < last ? -1 : 1)
  }
  return (
    <span className="yl-cgroup__count">
      <SwapText text={String(n)} dir={dir} />
    </span>
  )
}

export function ChatList({
  selected,
  onSelect,
  onNewChat,
  onGone,
}: {
  /** The chat you're on, if you're on one. */
  selected: string | null
  /** Opens a chat: in the tab you're on, or (`another`) in a tab of its own. */
  onSelect: (id: string, another?: boolean) => void
  /** A project's +: New chat on that project (by its folder; No folder's is empty), in the
      tab you're on or (`another`) a tab of its own. */
  onNewChat: (project: string, another?: boolean) => void
  /** A chat was deleted. */
  onGone: (id: string) => void
}) {
  // The host's chats (chat/store.ts), and in a plain browser the examples after them; the
  // pins are kept here, and one whose chat is gone is dropped once the host has said
  // which chats there are.
  const [{ chats: examples, pinned: kept }, setData] = useState(() => loadChats(EXAMPLES))
  const real = useChats()
  const known = useChatsKnown()
  // The icon and colour a project wears (New project's, or changed here), by its folder.
  const { opened } = useWorkspace()
  const glyphOf = (id: string) => opened.find((one) => one.id === id)?.icon
  const hueOf = (id: string) => opened.find((one) => one.id === id)?.color
  // A project's icon and colour being changed (right-click on its row), and its icon.
  const [lookFor, setLookFor] = useState<string | null>(null)
  const lookAnchor = useRef<HTMLElement | null>(null)
  // TasteCode's server keeps the pins, what's archived and the projects (features/sidebar);
  // a change of yours shows over them until it says the same.
  const wishes = useWishes()
  const places = placed(usePlaces(), wishes)
  const chats = [...real.map((one) => listed(shelved(one, wishes))), ...examples]
  const pinned = pinsOf(kept, chats)
  const [view, setViewState] = useState(loadView)
  const [now, setNow] = useState(() => Date.now())
  const [hold, setHold] = useState<Hold | null>(null)
  const [menu, setMenu] = useState<'organize' | 'chat' | 'project' | null>(null)
  const [menuChat, setMenuChat] = useState<string | null>(null)
  // A project's menu (right-click on its row), and a project being renamed.
  const [menuProject, setMenuProject] = useState<string | null>(null)
  const [renamingProject, setRenamingProject] = useState<string | null>(null)
  // Archived opens on demand, as the classic client's did.
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null)
  const [menuKeys, setMenuKeys] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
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
  const suppressClick = useRef(false)
  const keepFocus = useRef(false)
  const editing = useRef<string | null>(null)
  const projectEditing = useRef<string | null>(null)
  const slideBack = useRef<{ id: string; by: number } | null>(null)
  const refocus = useRef<string | null>(null)

  const {
    pinned: pins,
    sections,
    archived,
  } = organize(chats, pinned, view, now, hold, projectsOf(chats, EXAMPLES, places))
  const label = ORGANIZE.find((one) => one.id === view.organize)!.label
  const dragged = drag ? chats.find((chat) => chat.id === drag.id) : undefined

  /* ---------- Changing things ---------- */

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

  /** Notes where everything is, for the glide once the next change has moved it. `place`:
      where a dragged chat was let go, to fly from there. */
  const moving = (place?: Snapshot) => {
    if (list.current) flipFrom.current = snapshot(list.current, place)
  }

  /** What you've read: the host keeps it for its chats, this for the examples. */
  const setStatus = (id: string, status: ChatStatus) => {
    if (real.some((chat) => chat.id === id)) return markChat(id, status === 'ready')
    setChats(({ chats, pinned }) => ({
      chats: chats.map((chat) => (chat.id === id ? { ...chat, status } : chat)),
      pinned,
    }))
  }

  // A pinned chat that's gone leaves the pins.
  useEffect(() => {
    if (known && pinned.length !== kept.length) setChats(({ chats }) => ({ chats, pinned }))
  }, [known, pinned.length, kept.length])

  // The host changed the list (a chat started, finished, was renamed): the rows glide to
  // where that puts them, from where they are as it says so.
  useEffect(
    () =>
      beforeChatsChange(() => {
        if (!flipFrom.current) moving()
      }),
    [],
  )

  /** Whether the server keeps a chat's pin (it says one way or the other). */
  const keptThere = (id: string) => chats.find((chat) => chat.id === id)?.pinned !== undefined

  /** Pins a chat (at `at`, else last), or moves a pinned one there. */
  const pin = (id: string, at?: number, place?: Snapshot) => {
    moving(place)
    if (!pinned.includes(id) && keptThere(id)) pinChat(id, true)
    setChats(({ chats, pinned }) => {
      const rest = pinned.filter((one) => one !== id)
      const index = at === undefined ? rest.length : Math.min(at, rest.length)
      return { chats, pinned: [...rest.slice(0, index), id, ...rest.slice(index)] }
    })
  }

  const unpin = (id: string, place?: Snapshot) => {
    moving(place)
    if (keptThere(id)) pinChat(id, false)
    setChats(({ chats, pinned }) => ({ chats, pinned: pinned.filter((one) => one !== id) }))
  }

  const reorganize = (next: Organize) => {
    if (next === view.organize) return
    moving()
    setView({ ...view, organize: next })
  }

  const resort = (sort: Sort) => {
    if (sort === view.sort) return
    moving()
    setView({ ...view, sort })
  }

  const toggle = (which: 'collapsed' | 'more', key: string) =>
    setView({
      ...view,
      [which]: view[which].includes(key)
        ? view[which].filter((one) => one !== key)
        : [...view[which], key],
    })

  /** Opens a chat (`another`: in a tab of its own, as a ⌘ click, a middle click and the
      menu's "Open in new tab" do). A new one is read but held where it's listed until you
      move on. */
  const open = (chat: Chat, another = false) => {
    if (menu) setMenu(null)
    if (chat.id === selected) return
    moving()
    setHold(chat.status === 'ready' ? { id: chat.id, status: 'ready' } : null)
    if (chat.status === 'ready') setStatus(chat.id, 'idle')
    onSelect(chat.id, another)
  }

  // You moved on (to a module, say): a chat held in place goes where its state puts it.
  useEffect(() => {
    if (!hold || hold.id === selected) return
    moving()
    setHold(null)
  }, [selected])

  // The times at the rows' ends keep up.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  // The lifted copy of a dragged chat is drawn over everything, in the app's shell.
  useLayoutEffect(() => {
    setHost(list.current?.closest<HTMLElement>('.nd') ?? null)
  }, [])

  // After a change: the glide from where things were. And focus back where it was, on a
  // pin that moved or a chat whose rename ended.
  useLayoutEffect(() => {
    const from = flipFrom.current
    flipFrom.current = null
    if (from && list.current) play(list.current, from)
    const id = refocus.current
    refocus.current = null
    if (id) {
      list.current
        ?.querySelector<HTMLElement>(`[data-flip="chat:${id}"] .yl-crow__main`)
        ?.focus({ preventScroll: true })
    }
    // A rename that ended with its text scrolled along: the title glides back to its
    // start from there.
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

  /* ---------- Menus ---------- */

  const openOrganize = (fromKeys: boolean) => {
    if (menu === 'organize') return setMenu(null)
    menuReturn.current = organizeButton.current
    setMenuKeys(fromKeys)
    setMenu('organize')
  }

  /** A chat's ⋯ menu: hung from its ⋯ button, its icons under the button's, or at the
      pointer for a right-click (`point`; `anchor` is then its row, whose clicks it lets
      through). */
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

  const closeMenu = (returnFocus: boolean) => {
    setMenu(null)
    if (returnFocus && !keepFocus.current) menuReturn.current?.focus({ preventScroll: true })
    keepFocus.current = false
  }

  const menuOf = chats.find((chat) => chat.id === menuChat)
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
        ...(menuOf.status === 'ready' || menuOf.status === 'idle'
          ? [
              {
                id: 'read',
                label: menuOf.status === 'ready' ? 'Mark as read' : 'Mark as unread',
                icon: <UnreadIcon />,
              },
            ]
          : []),
        // Archive: where the server keeps it, and not a chat that's pinned, working or
        // waiting for you (the classic client's rule; the server turns those down).
        ...(menuOf.archived === undefined
          ? []
          : menuOf.archived
            ? [{ id: 'archive', label: 'Unarchive', icon: <UnarchiveIcon /> }]
            : !pinned.includes(menuOf.id) &&
                menuOf.status !== 'running' &&
                menuOf.status !== 'waiting'
              ? [{ id: 'archive', label: 'Archive', icon: <ArchiveIcon /> }]
              : []),
      ]
    : []

  const pickForChat = (choice: string) => {
    if (!menuOf) return
    if (choice === 'tab') {
      open(menuOf, true)
    } else if (choice === 'pin') {
      if (pinned.includes(menuOf.id)) unpin(menuOf.id)
      else pin(menuOf.id)
    } else if (choice === 'rename') {
      keepFocus.current = true
      startRename(menuOf.id)
    } else if (choice === 'read') {
      moving()
      if (hold?.id === menuOf.id) setHold(null)
      setStatus(menuOf.id, menuOf.status === 'ready' ? 'idle' : 'ready')
    } else if (choice === 'archive') {
      moving()
      if (hold?.id === menuOf.id) setHold(null)
      archiveChat(menuOf.id, !menuOf.archived)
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
  ) => {
    menuAnchor.current = anchor
    menuReturn.current = back
    setMenuPoint(point)
    setMenuProject(id)
    setMenuKeys(point === null)
    setMenu('project')
  }

  const projectMenuOf = menuProject ? placeOf(menuProject) : undefined
  /** The real chats in the project the menu is for, the archived ones too. */
  const projectChats = projectMenuOf
    ? chats.filter((chat) => chat.real && chat.project === projectMenuOf.path)
    : []
  const projectChoices: Choice[] = projectMenuOf
    ? [
        {
          id: 'pin',
          label: projectMenuOf.pinned ? 'Unpin' : 'Pin',
          icon: <PinIcon pinned={projectMenuOf.pinned} />,
        },
        { id: 'rename', label: 'Rename', icon: <PencilIcon /> },
        {
          id: 'look',
          label: 'Icon and colour…',
          icon: (
            <ProjectIcon
              id={glyphOf(projectMenuOf.path)}
              className={colorClass(hueOf(projectMenuOf.path))}
            />
          ),
        },
      ]
    : []

  const pickForProject = (choice: string) => {
    const place = projectMenuOf
    if (!place) return
    if (choice === 'pin') {
      moving()
      pinPlace(place.path, !place.pinned)
    } else if (choice === 'rename') {
      keepFocus.current = true
      projectEditing.current = place.path
      setRenamingProject(place.path)
    } else if (choice === 'look') {
      keepFocus.current = true
      lookAnchor.current =
        list.current?.querySelector<HTMLElement>(
          `[data-flip="project:${CSS.escape(place.path)}"] .yl-cproj__icon`,
        ) ?? null
      setLookFor(place.path)
    }
  }

  const endProjectRename = (path: string, value: string | null) => {
    // Once: the field going (Enter, Escape) takes its focus with it too.
    if (projectEditing.current !== path) return
    projectEditing.current = null
    setRenamingProject(null)
    const name = value?.trim()
    if (name && name !== placeOf(path)?.name) renamePlace(path, name)
    list.current
      ?.querySelector<HTMLElement>(`[data-flip="project:${CSS.escape(path)}"] .yl-cproj`)
      ?.focus({ preventScroll: true })
  }

  /* ---------- Renaming ---------- */

  const startRename = (id: string) => {
    editing.current = id
    setRenaming(id)
  }

  /** `scrolled`: how far the field's text had scrolled, so the title can glide back from
      there instead of jumping to its start. */
  const endRename = (value: string | null, scrolled = 0) => {
    const id = editing.current
    if (!id) return
    editing.current = null
    slideBack.current = scrolled > 0.5 ? { id, by: scrolled } : null
    const title = value?.trim()
    if (title && real.some((chat) => chat.id === id)) renameChat(id, title)
    else if (title) {
      setChats(({ chats, pinned }) => ({
        chats: chats.map((chat) => (chat.id === id ? { ...chat, title } : chat)),
        pinned,
      }))
    }
    setRenaming(null)
    refocus.current = id
  }

  /* ---------- Dragging ---------- */

  /** Where a dragged chat would land in Pinned, or null: outside it. */
  const landing = (x: number, y: number, from: number | null): number | null => {
    const area = scroller.current?.getBoundingClientRect()
    if (!area || x < area.left - SLACK || x > area.right + SLACK) return null
    const box = pinsBox.current
    if (!box) {
      // Its accordion's height, not the field's: the field is full height even while the
      // accordion is still opening round it.
      const field = dropField.current?.closest('.yl-acc')?.getBoundingClientRect()
      return field && field.height > 8 && y >= field.top - SLACK && y <= field.bottom + SLACK
        ? 0
        : null
    }
    const rect = box.getBoundingClientRect()
    // From the Pinned heading above the pins to just past the last.
    if (y < rect.top - 28 - SLACK || y > rect.bottom + SLACK) return null
    const others = pinned.length - (from === null ? 0 : 1)
    let at = 0
    for (let slot = 0; slot < others; slot++) if (y > rect.top + slot * STEP + 2 + 14) at++
    return at
  }

  /** Where a pin stands while a drag is on: the others part to open its landing place. */
  const shiftOf = (index: number) => {
    if (!drag || drag.over === null) return 0
    const { from, over } = drag
    if (from === null) return index >= over ? STEP : 0
    if (index === from) return 0
    const without = index < from ? index : index - 1
    return ((without < over ? without : without + 1) - index) * STEP
  }

  const press = (e: ReactPointerEvent<HTMLButtonElement>, chat: Chat) => {
    if (e.button !== 0 || drag || renaming) return
    const row = e.currentTarget.closest<HTMLElement>('.yl-crow')
    if (!row) return
    const startX = e.clientX
    const startY = e.clientY
    const box = row.getBoundingClientRect()
    const from = pinned.includes(chat.id) ? pinned.indexOf(chat.id) : null
    let current: Drag | null = null
    let pointer = { x: startX, y: startY }
    let frame = 0

    const update = () => {
      if (!current) return
      const over = landing(pointer.x, pointer.y, from)
      if (over !== current.over) {
        current = { ...current, over }
        setDrag(current)
      }
    }

    // Near the list's top or bottom, it scrolls, faster the closer.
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
      if (!current) frame = requestAnimationFrame(scroll)
      current = {
        id: chat.id,
        from,
        over: landing(ev.clientX, ev.clientY, from),
        box,
        dx,
        dy,
        returning: false,
      }
      setDrag(current)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      cancelAnimationFrame(frame)
      if (!current) return
      // The click that ends a drag doesn't open the chat.
      suppressClick.current = true
      window.setTimeout(() => (suppressClick.current = false), 0)
      drop(current)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** Let go: into Pinned (pinned there, or moved there), out of it (unpinned), or
      elsewhere (it slides back). Into or out of Pinned it flies from where it was let go. */
  const drop = (done: Drag) => {
    const copy = ghost.current
    const place: Snapshot = copy
      ? new Map([[`chat:${done.id}`, { box: copy.getBoundingClientRect(), copy: stillCopy(copy) }]])
      : new Map()
    if (done.over !== null || done.from !== null) {
      // The room made for it (the drop field, the parted pins) goes at once: the chat
      // takes its place, so nothing below jumps.
      const box = list.current
      if (box) {
        box.dataset['instant'] = ''
        window.setTimeout(() => delete box.dataset['instant'], 60)
      }
      if (done.over !== null) pin(done.id, done.over, place)
      else unpin(done.id, place)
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

  /* ---------- Rows ---------- */

  const onRowKey = (e: KeyboardEvent<HTMLButtonElement>, chat: Chat, pinAt?: number) => {
    if (e.key === 'F2') {
      e.preventDefault()
      startRename(chat.id)
      return
    }
    if (pinAt === undefined || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    const to = pinAt + (e.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= pinned.length) return
    refocus.current = chat.id
    pin(chat.id, to)
  }

  /** Right-click opens the menu at the pointer; the keyboard's menu key, from the ⋯. */
  const onContextMenu = (e: MouseEvent<HTMLButtonElement>, chat: Chat) => {
    e.preventDefault()
    const row = e.currentTarget.closest<HTMLElement>('.yl-crow')
    if (!row) return
    if (e.button === 2) {
      openChatMenu(chat, row, e.currentTarget, false, { x: e.clientX, y: e.clientY })
      return
    }
    const more = row.querySelector<HTMLElement>('.yl-crow__act[aria-haspopup]')
    openChatMenu(chat, more ?? row, e.currentTarget, true)
  }

  const row = (chat: Chat, pinAt?: number): ReactNode => {
    const isPinned = pinAt !== undefined
    const current = chat.id === selected
    // At the end, how long ago (by the sort's time). The project would crowd the title
    // out of a 240px sidebar.
    const meta = ago(timeOf(chat, view.sort), now)
    const menuOpen = menu === 'chat' && menuChat === chat.id
    const isRenaming = renaming === chat.id
    return (
      <div
        key={chat.id}
        className="yl-crow"
        data-flip={`chat:${chat.id}`}
        data-status={chat.status}
        data-current={current || undefined}
        data-menu={menuOpen || undefined}
        data-renaming={isRenaming || undefined}
        data-dragged={drag?.id === chat.id && !drag.returning ? '' : undefined}
        style={isPinned && drag ? { translate: `0 ${shiftOf(pinAt)}px` } : undefined}
      >
        {/* Renaming: the field's card, drawn in from the row's edges (desktop.css). */}
        <span className="yl-crow__field" aria-hidden />
        <button
          className="yl-crow__main"
          aria-current={current ? 'page' : undefined}
          tabIndex={isRenaming ? -1 : undefined}
          aria-keyshortcuts={isPinned ? 'Alt+ArrowUp Alt+ArrowDown F2' : 'F2'}
          onPointerDown={(e) => press(e, chat)}
          onClick={(e) => {
            if (!suppressClick.current) open(chat, e.metaKey || e.ctrlKey)
          }}
          onMouseDown={(e) => {
            // A middle click opens it in a new tab (and mustn't start scrolling).
            if (e.button === 1) e.preventDefault()
          }}
          onAuxClick={(e) => {
            if (e.button === 1) open(chat, true)
          }}
          onContextMenu={(e) => onContextMenu(e, chat)}
          onKeyDown={(e) => onRowKey(e, chat, pinAt)}
        >
          <span className="yl-crow__mark" key={chat.status}>
            <Mark status={chat.status} id={chat.id} />
            {SAID[chat.status] && <span className="yl-sr">{SAID[chat.status]}: </span>}
          </span>
          <span className="yl-crow__title">
            <span className="yl-crow__text">{chat.title}</span>
          </span>
          <span className="yl-crow__end">
            <span className="yl-crow__room" aria-hidden />
            <span className="yl-crow__meta">{meta}</span>
          </span>
        </button>
        {isRenaming && (
          <input
            className="yl-crow__input"
            aria-label="Chat name"
            defaultValue={chat.title}
            spellCheck={false}
            autoComplete="off"
            ref={(input) => {
              if (input && document.activeElement !== input) {
                input.focus({ preventScroll: true })
                input.select()
              }
            }}
            onKeyDown={(e) => {
              e.stopPropagation()
              const field = e.currentTarget
              if (e.key === 'Enter') endRename(field.value, field.scrollLeft)
              else if (e.key === 'Escape') endRename(null, field.scrollLeft)
            }}
            onBlur={(e) => endRename(e.currentTarget.value, e.currentTarget.scrollLeft)}
          />
        )}
        <span className="yl-crow__actions">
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

  /** A group's chats: its first few, then the rest behind "Show more" (the chat you're on
      is always shown). */
  const rowsOf = (key: string, all: Chat[], first: number) => {
    const shown = all.filter((chat, index) => index < first || chat.id === selected)
    const rest = all.filter((chat) => !shown.includes(chat))
    const more = view.more.includes(key)
    return (
      <>
        {shown.map((chat) => row(chat))}
        {rest.length > 0 && (
          <>
            <div className="yl-acc" data-open={more || undefined} inert={!more}>
              <div className="yl-acc__inner">{rest.map((chat) => row(chat))}</div>
            </div>
            <button
              className="yl-chats__more"
              data-flip={`more:${key}`}
              aria-expanded={more}
              onClick={() => toggle('more', key)}
            >
              <span>{more ? 'Show less' : `Show ${rest.length} more`}</span>
              <ChevronIcon size={12} className="yl-chats__more-chevron" />
            </button>
          </>
        )}
      </>
    )
  }

  const pinsRoom = drag && drag.from === null && drag.over !== null ? STEP : 0
  const archivedShown = archivedOpen || archived.some((chat) => chat.id === selected)

  return (
    <nav ref={scroller} className="yl-chats" aria-label="Chats">
      <div ref={list} className="yl-chats__list" data-dragging={drag ? '' : undefined}>
        {/* Nothing pinned yet: while a chat is dragged, a field to drop it on. */}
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
              {pins.map((chat, index) => row(chat, index))}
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
          {chats.length === 0 && known && (
            <div className="yl-chats__empty yl-chats__empty--none">No chats yet</div>
          )}
          {sections.map((section) => {
            if (section.kind === 'project') {
              const unfolded = !view.collapsed.includes(section.key)
              const quiet = unfolded ? null : loudest(section.chats)
              return (
                <div key={section.key} className="yl-chats__group yl-chats__group--project">
                  {/* The row, and over its end under the pointer a + that starts a new chat
                      in the project (the user's ask), as a chat row's pin and ⋯ sit. */}
                  <div className="yl-cproj__row" data-flip={section.key}>
                    <button
                      className="yl-cproj"
                      aria-expanded={unfolded}
                      onClick={() => toggle('collapsed', section.key)}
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
                      <span className="yl-cproj__name">{section.project.name}</span>
                      {quiet && (
                        <span className="yl-cproj__mark" key={quiet}>
                          <Mark status={quiet} id={section.key} />
                        </span>
                      )}
                      <span className="yl-cproj__room" aria-hidden />
                    </button>
                    {renamingProject === section.project.id && (
                      <input
                        className="f-sidebar-rename"
                        aria-label="Project name"
                        defaultValue={section.project.name}
                        spellCheck={false}
                        autoComplete="off"
                        ref={(input) => {
                          if (input && document.activeElement !== input) {
                            input.focus({ preventScroll: true })
                            input.select()
                          }
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === 'Enter')
                            endProjectRename(section.project.id, e.currentTarget.value)
                          else if (e.key === 'Escape') endProjectRename(section.project.id, null)
                        }}
                        onBlur={(e) => endProjectRename(section.project.id, e.currentTarget.value)}
                      />
                    )}
                    <button
                      className={`yl-crow__act yl-cproj__new${renamingProject === section.project.id ? ' f-sidebar-away' : ''}`}
                      aria-label={`New chat in ${section.project.name}`}
                      onClick={(e) => onNewChat(section.project.id, e.metaKey || e.ctrlKey)}
                      onMouseDown={(e) => {
                        // A middle click opens it in a new tab (and mustn't start scrolling).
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
                      {section.chats.length ? (
                        rowsOf(section.key, section.chats, FIRST.project)
                      ) : (
                        <div className="yl-chats__empty">No chats yet</div>
                      )}
                    </div>
                  </div>
                </div>
              )
            }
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
                      {rowsOf(section.key, section.chats, FIRST.group)}
                    </div>
                  </div>
                </div>
              )
            }
            return (
              <div key={section.key} className="yl-chats__group">
                {rowsOf(section.key, section.chats, Infinity)}
              </div>
            )
          })}
        </section>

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
              <div className="yl-acc" data-open={archivedShown || undefined} inert={!archivedShown}>
                <div className="yl-acc__inner">{rowsOf('archived', archived, FIRST.group)}</div>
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
        ]}
        onPick={(id) => reorganize(id as Organize)}
        onClose={closeMenu}
      />
      <ChoiceMenu
        open={menu === 'chat'}
        fromKeys={menuKeys}
        anchor={menuAnchor}
        label="Chat"
        width={184}
        iconMid={MORE_ICON}
        point={menuPoint}
        choices={chatChoices}
        value=""
        actions={
          menuOf?.real
            ? [
                {
                  id: 'delete',
                  label: 'Delete chat…',
                  icon: <TrashIcon />,
                  confirm: {
                    detail: 'Its messages go from Yolren. The files it changed stay as they are.',
                    verb: 'Delete',
                  },
                  onSelect: () => {
                    const id = menuOf.id
                    setMenu(null)
                    deleteChat(id)
                    onGone(id)
                  },
                },
              ]
            : []
        }
        onPick={pickForChat}
        onClose={closeMenu}
      />
      <ChoiceMenu
        open={menu === 'project'}
        fromKeys={menuKeys}
        anchor={menuAnchor}
        label="Project"
        width={216}
        iconMid={PROJECT_ICON}
        point={menuPoint}
        choices={projectChoices}
        value=""
        actions={
          projectMenuOf
            ? [
                ...(projectChats.length > 0
                  ? [
                      {
                        id: 'delete',
                        label: 'Delete chats…',
                        icon: <TrashIcon />,
                        confirm: {
                          detail: deleteChatsDetail(projectChats.length),
                          verb: 'Delete',
                        },
                        onSelect: () => {
                          setMenu(null)
                          moving()
                          for (const chat of projectChats) {
                            deleteChat(chat.id)
                            onGone(chat.id)
                          }
                        },
                      },
                    ]
                  : []),
                {
                  id: 'remove',
                  label: 'Remove from sidebar…',
                  icon: <RemoveFolderIcon />,
                  confirm: { detail: removeDetail(projectChats), verb: 'Remove' },
                  onSelect: () => {
                    const path = projectMenuOf.path
                    setMenu(null)
                    moving()
                    removePlace(path)
                    // Its chats leave the list with it (they come back with the folder).
                    for (const chat of projectChats) onGone(chat.id)
                  },
                },
              ]
            : []
        }
        onPick={pickForProject}
        onClose={closeMenu}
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

      {drag &&
        dragged &&
        host &&
        createPortal(
          <div
            ref={ghost}
            className="yl-chats__ghost"
            aria-hidden
            style={{
              left: drag.box.left + drag.dx,
              top: drag.box.top + drag.dy,
              width: drag.box.width,
            }}
          >
            <span className="yl-crow__mark">
              <Mark status={dragged.status} id={dragged.id} />
            </span>
            <span className="yl-crow__title">{dragged.title}</span>
          </div>,
          host,
        )}
    </nav>
  )
}
