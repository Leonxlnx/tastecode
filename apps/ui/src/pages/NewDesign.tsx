import {
  Activity,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { flushSync } from 'react-dom'
import '../styles/new-design.css'
import '../styles/features/tab-pages.css'
import { AgentsCard } from '../AgentsCard'
import { NewLook } from '../features/upgrade/NewLook'
import { ImportOffer } from '../features/imports/ImportOffer'
import { ConnectionLine } from '../features/sidebar/ConnectionLine'
import { CHAT_LEFT_OUT } from '../features/sidebar/server-start'
import { sayNotice } from '../features/sidebar/store'
import { FolderDropArea } from '../features/sidebar/FolderDropArea'
import { giveFiles, useFolderDrop } from '../features/sidebar/folderDrop'
import { Welcome } from '../Welcome'
import { useOnboardAsked } from '../features/onboard/state'
import {
  afterSettings,
  emptyPanelAddress,
  mayMoveFocus,
  shownAddress,
  shownChatBox,
  shownField,
} from './focusReturn'
import { recentFirst, rests } from './rest'
import { railFits, roomIn } from './room'
import { ChatView } from '../chat/ChatView'
import { keepViews } from '../chat/follow'
import {
  askFind,
  leaveChatsAhead,
  leaveCrashedChat,
  searchMessages,
  setChatCovered,
  setCurrentChat,
  stopChat,
  useChats,
  useChatsKnown,
} from '../chat/store'
import { Composer } from '../Composer'
import { host } from '../host'
import { onMenuCommand, shownProjectChip, steppedTab } from '../desktopMenu'
import { toggleFast } from '../features/agentset/fast'
import { NotesInWindow } from '../features/notify/InWindow'
import { openPlace, sideOf, WAITING_TAG } from '../features/notify/places'
import { onNotified } from '../features/notify/system'
import {
  AppearanceIcon,
  BrowserIcon,
  ChatIcon,
  HideChatIcon,
  NewTabIcon,
  NoFolderIcon,
  PlayIcon,
  RightPanelIcon,
  SettingsIcon,
  StopIcon,
  TerminalIcon,
  WaitingIcon,
  YouIcon,
} from '../icons'
import { isWaitingKey, WAITING_KEYS } from '../features/waiting/keys'
import { ownPress, REOPEN_TAB_KEYS, windowChords } from '../appKeys'
import { useKeys } from '../features/shortcuts/keys'
import { windowKeysFromPages } from '../features/browser/shell'
import { WAITING_WORDS } from '../features/waiting/items'
import { Palette, type PaletteItem } from '../Palette'
import { canStop } from '../chat/background-words'
import { MessageIndexHost } from '../chat/MessageIndex'
import { INDEX_KEYS, openIndex, useJumpAsk } from '../chat/navigator'
import { shellBridge } from '../shell'
import { shownLook, toggleLook } from '../theme'
import { isGoing, latestChats, listed } from '../chats'
import { NO_FOLDER } from '../places'
import {
  allProjects,
  chooseProject,
  openFolder,
  placeName,
  refreshProject,
  switchProject,
  useWorkspace,
} from '../workspace'
import { early, loadAhead } from './ahead'
import { NewChatIcon } from './NewChatIcon'
import { ChatList, Mark } from '../ChatList'
import { ModuleNav } from '../ModuleNav'
import {
  chatOf,
  closeTab,
  moveTab,
  goTo,
  inView,
  leaveChat,
  leftChatOut,
  loadPages,
  NEW_CHAT_KEYS,
  NEW_TAB_KEYS,
  openTab,
  reopenTab,
  pageOn,
  PageTabs,
  savePages,
  SHUT,
  turnTo,
  withoutChats,
  withPanel,
  withState,
  type Pages,
  type PageTab,
  type TabPanel,
} from '../PageTabs'
import { moved } from '../tabs'
import { browserStateOf, kindOf } from '../pageKinds'
import { linkTabOf, onTabAsk, type TabAsk } from '../tabAsk'
import { ZoomPill } from '../ZoomPill'
import { ImagePeek } from '../ImagePeek'
import { ProfileMenu } from '../ProfileMenu'
import { watchChats } from '../signals'
import {
  loadPanel,
  paneForKey,
  paneWidth,
  PANEL_WIDTH,
  panelTools,
  RightPanel,
  savePanel,
  tabForTool,
  toolOfTab,
  type PaneId,
  type PanelState,
  type PanelWidths,
  type TabId,
} from '../RightPanel'
import { askToClose, paneKey } from '../panel/leave'
import { useFolder } from '../panel/parts'
import { askRun, useScripts } from '../panel/scripts'
import { EDITOR_KEYS, openInEditor, useEditors } from '../features/editors/editors'
import { EditorIcon } from '../features/editors/EditorIcon'
import { MenuBar } from '../features/menubar/MenuBar'
import { bringSideChat, SIDE_BACK, sideChatReturned } from '../panel/SideChat'
import { Tip } from '../Tip'
import { WindowControls } from '../WindowControls'
import { bezier, reducedMotion, tween } from './motion'
import { useLinger } from '../linger'
import {
  CloseIcon,
  CloseSidebarIcon,
  FolderIcon,
  FolderOpenIcon,
  NewProjectIcon,
  PullRequestIcon,
  ScanSearchIcon,
} from './NavIcons'
import { openNewProject, useNewProject } from '../projectDialog'
import { onSettingsAsk } from '../settingsAsk'
import { SettingsRow } from '../features/sidebar/SettingsRow'
import { onPullRequestAsk } from '../features/commit/ask'
import { paletteActions } from '../features/entries'
import { useCanSendFeedback } from '../features/feedback/feedback'
import { onHomeEditAsk } from '../features/home/askEdit'
import { HomeFace } from '../features/home/HomeFace'
import { FeedbackSheet } from '../Feedback'
import { ContextSheet } from '../features/folders/ContextSheet'
import type { SettingsSection } from '../Settings'
import { typesCharacter } from '../engine/lib/shortcut-keys'
import { faceOf, shownName, useMe } from '../me'

const easeDrawer = bezier(0.35, 0, 0.65, 1)
/** Large surfaces take 240 to 320 ms. The card's margin goes with the drawer (new-design.css). */
const DRAWER_MS = 300
const easePanelIn = bezier(0.22, 1, 0.36, 1)
const easePanelOut = bezier(0.5, 0, 0.75, 0.6)
const PANEL_IN_MS = 320
const PANEL_OUT_MS = 240
const WIDE_MS = 320
/** How the sidebar slides by itself; for the right panel it goes as that does, or the page between
    them would be squeezed and let go again on the way. */
type Pace = { ms: number; ease: (t: number) => number }
const DRAWER: Pace = { ms: DRAWER_MS, ease: easeDrawer }
const WITH_PANEL_IN: Pace = { ms: PANEL_IN_MS, ease: easePanelIn }
const WITH_PANEL_OUT: Pace = { ms: PANEL_OUT_MS, ease: easePanelOut }
const WITH_PANEL_WIDE: Pace = { ms: WIDE_MS, ease: easePanelIn }
/** The sidebar's width, until the page says it (--nd-rail-w). */
const RAIL_WIDTH = 240
const PEEK_INSET = 8
const PEEK_HIDE = PEEK_INSET + 32
const PEEK_IN_MS = 300
const PEEK_OUT_MS = 220
const easePeekIn = bezier(0.25, 1, 0.5, 1)
const easePeekOut = bezier(0.4, 0, 1, 1)
const PEEK_DWELL_MS = 60
const PEEK_LINGER_MS = 320

const PEEK_VARS = ['--nd-peek-x', '--nd-peek-k', '--nd-peek-inset', '--nd-peek-p']

const SLIDE_VARS = ['--nd-card-left', '--nd-rail-fade']

const snap = (px: number) => {
  const dpr = window.devicePixelRatio || 1
  return Math.round(px * dpr) / dpr
}

const railFade = (open: number) => {
  const t = Math.min(1, Math.max(0, (open - 0.4) / 0.4))
  return t * t * (3 - 2 * t)
}

const Settings = early(() => import('../Settings').then((m) => ({ default: m.Settings })))
const NewProject = early(() => import('../NewProject').then((m) => ({ default: m.NewProject })))
const Waiting = early(() =>
  import('../features/waiting/Waiting').then((m) => ({ default: m.Waiting })),
)
const PullRequests = early(() =>
  import('../PullRequests').then((m) => ({ default: m.PullRequests })),
)
const Profile = early(() => import('../Profile').then((m) => ({ default: m.Profile })))
const BrowserPane = early(() =>
  import('../panel/Browser').then((m) => ({ default: m.BrowserPane })),
)
const TerminalPane = early(() =>
  import('../panel/Terminal').then((m) => ({ default: m.TerminalPane })),
)

/** How long a page that leaves stays drawn while it fades (desktop.css, --dur-page-out). */
const PAGE_OUT_MS = 120

/** How long Settings stays drawn as it goes (settings-sheet.css). */
const SETTINGS_OUT_MS = 130
const SETTINGS_UP = ['settings']
const NOTHING_UP: string[] = []

/** A page in the main card: a tab that turns to another page is another one. */
const sheetOf = (tab: PageTab) => `${tab.id} ${tab.page} ${tab.draft ?? ''}`

/** The same chat, draft or page twice: the one that leaves goes at once, so what its box holds is
    there for the one that comes. Browser and Terminal tabs have nothing in common but their kind. */
const twins = (a: PageTab, b: PageTab) =>
  a.page === b.page && a.draft === b.draft && a.page !== 'browser' && a.page !== 'terminal'

const MAC = navigator.userAgent.includes('Mac')
const SIDEBAR_KEYS = MAC ? '⌘B' : 'Ctrl B'
const SEARCH_KEYS = MAC ? '⌘K' : 'Ctrl K'
const RIGHT_PANEL_KEYS = MAC ? '⌥⌘B' : 'Ctrl Alt B'
const WIDE_KEYS = MAC ? '⌥⌘E' : 'Ctrl Alt E'

export function NewDesign() {
  /** The sidebar as the person has it; it is folded for as long as the window has no room for it. */
  const [railKept, setRailKept] = useState(true)
  const [peek, setPeek] = useState(false)
  const shell = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLElement>(null)
  const [pages, setPages] = useState(loadPages)
  useEffect(() => savePages(pages), [pages])
  useEffect(() => loadAhead(), [])
  // A chat that's gone (deleted here, or in another window) takes its tabs with it. A plain
  // browser's examples aren't the store's chats, so nothing is closed for it there.
  const chats = useChats()
  const keys = useKeys()
  const chatsKnown = useChatsKnown()
  if (host.available && chatsKnown) {
    const left = withoutChats(pages, (id) => !chats.some((one) => one.id === id))
    if (left !== pages) setPages(left)
  }
  const active = pageOn(pages)
  const liveTabs = new Map(pages.tabs.map((tab) => [tab.id, tab]))
  const [visited, setVisited] = useState(() => [pages.on])
  const keptTabs = visited.filter((id) => liveTabs.has(id))
  if (!keptTabs.includes(pages.on) && liveTabs.has(pages.on)) keptTabs.push(pages.on)
  if (keptTabs.length !== visited.length || keptTabs.some((id, i) => id !== visited[i]))
    setVisited(keptTabs)
  // The tabs in the order they were last in front: a chat in a tab further back than the one
  // just left gives its column back while it waits (ChatView's `resting`).
  const [recent, setRecent] = useState(() => [pages.on])
  if (recent[0] !== pages.on) setRecent(recentFirst(recent, pages.on, pages.tabs))
  // The pages drawn: a visited tab's page stays mounted while another is up, if its kind keeps it,
  // and one that leaves stays until it has faded (linger.ts).
  const front = liveTabs.get(pages.on)
  // The page the window started with is there without a fade, and so is a chat just sent from New
  // chat. Both for that once: a page that is come back to fades as any other.
  const [firstSheet, setFirstSheet] = useState(() => (front ? sheetOf(front) : null))
  if (firstSheet !== null && (!front || sheetOf(front) !== firstSheet)) setFirstSheet(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  if (sentTo !== null && front?.page !== `chat:${sentTo}`) setSentTo(null)
  const [crashed, setCrashed] = useState<string | null>(null)
  const isGoneChat = (id: string | null) =>
    id !== null &&
    (id === crashed || (host.available && chatsKnown && !chats.some((one) => one.id === id)))
  const sheets = useLinger(
    keptTabs
      .map((id) => liveTabs.get(id)!)
      .filter((tab) => tab.id === pages.on || kindOf(tab.page)?.stays),
    sheetOf,
    PAGE_OUT_MS,
  ).filter(
    ({ item, gone }) =>
      !gone || !(isGoneChat(chatOf(item.page)) || pages.tabs.some((tab) => twins(tab, item))),
  )
  const lately = useLinger([pages.on], String, PAGE_OUT_MS)
  const [before, setBefore] = useState<string | null>(null)
  // What had the focus when Settings opened: it gets it back when Settings closes.
  const settingsOpener = useRef<Element | null>(null)
  const mainCard = useRef<HTMLElement>(null)
  const chat = chatOf(active)
  useEffect(() => setCurrentChat(chat), [chat])
  // The chat last in front in a card tab: a Browser tab's notes go to its box.
  const lastChat =
    recent
      .map((id) => pages.tabs.find((one) => one.id === id))
      .map((one) => (one ? chatOf(one.page) : null))
      .find((id) => id !== null) ?? null
  const [profileOpen, setProfileOpen] = useState(false)
  const me = useMe()
  const switcher = useRef<HTMLButtonElement>(null)
  const sliding = useRef<(() => void) | null>(null)
  const peekAt = useRef(0)
  const peeking = useRef<(() => void) | null>(null)
  const pinning = useRef(false)
  const hovering = useRef(false)
  const peekTimer = useRef<number | undefined>(undefined)
  const [widths, setWidths] = useState<PanelWidths>(() => {
    const { width, browser } = loadPanel()
    return browser === undefined ? { width } : { width, browser }
  })
  // The panel as the tab keeps it, and as it is shown: with no room for a chat beside it (a small
  // or zoomed window) it covers the chat, as Hide chat does, and gives it back when there is room.
  const kept = pages.tabs.find((tab) => tab.id === pages.on)?.panel ?? SHUT
  // What the window has room for, told by its width alone: a tab that comes up with another panel
  // has the sidebar as it will be in its first frame.
  const [roomFor, setRoomFor] = useState(() =>
    roomIn({ room: window.innerWidth, rail: RAIL_WIDTH }, PANEL_WIDTH.min, true),
  )
  const cramped = !roomFor.panel
  const beside = kept.open && !kept.wide
  const tight = !(beside && !cramped ? roomFor.between : roomFor.rail)
  const railOpen = railKept && !tight
  /** With no room for the sidebar its button brings it over the page, where it stays until it is
      put away, or something in it was chosen. */
  const [held, setHeld] = useState(false)
  const heldNow = useRef(false)
  const railUp = railOpen || held
  const panel: PanelState = {
    ...kept,
    width: paneWidth(widths, kept.pane),
    wide: kept.open && (kept.wide || cramped),
  }
  const [panelShown, setPanelShown] = useState(panel.open)
  const [wideShown, setWideShown] = useState(panel.open && panel.wide)
  const panelSliding = useRef<(() => void) | null>(null)
  const panelColumn = useRef<HTMLElement | null>(null)
  const keepPanel = (change: Partial<TabPanel>) => setPages((was) => withPanel(was, was.on, change))
  const inBrowser = panel.pane !== null && toolOfTab(panel.pane) === 'browser'
  /** For what is up: a page has a width of its own. None is the one it starts with. */
  const keepWidth = (to: number | null) => {
    const { width, browser } = widths
    const next: PanelWidths = inBrowser
      ? { width, ...(to === null ? {} : { browser: to }) }
      : { width: to ?? PANEL_WIDTH.start, ...(browser === undefined ? {} : { browser }) }
    setWidths(next)
    savePanel({ ...panel, wide: kept.wide, ...next })
  }

  const setWide = (wide: boolean) => {
    if (!panel.open || wide === panel.wide) return
    // No room for both: the chat shown means the panel put away.
    if (!wide && cramped) return setPanelOpen(false)
    keepPanel({ wide })
    const root = shell.current
    const column = panelColumn.current
    const railBox = rail.current?.getBoundingClientRect()
    if (!root || !column || !railBox) return setWideShown(wide)
    panelSliding.current?.()
    root.style.removeProperty('--yl-panel-now')
    const inset = cssPx('--nd-card-inset', 8)
    // The sidebar folds or comes back with it, where the window has room for one of them.
    const railTo = railAfter(!wide)
    const room = window.innerWidth - railTo
    const from = column.getBoundingClientRect().left - railBox.right
    const fit = Math.max(PANEL_WIDTH.min, Math.min(panel.width, room - 460))
    const to = wide ? (railTo ? 0 : inset) : room - fit - inset
    const frame = (w: number) => root.style.setProperty('--yl-main-now', `${snap(w)}px`)
    const done = () => {
      panelSliding.current = null
      root.style.removeProperty('--yl-main-now')
      if (!wide) flushSync(() => setWideShown(false))
    }
    frame(from)
    if (wide) flushSync(() => setWideShown(true))
    if (reducedMotion()) {
      done()
      return
    }
    slideRailWith(railTo, WITH_PANEL_WIDE)
    panelSliding.current = tween(from, to, WIDE_MS, easePanelIn, frame, done)
  }

  const [panelFor, setPanelFor] = useState(pages.on)
  const [crampedFor, setCrampedFor] = useState(cramped)
  if (panelFor !== pages.on || crampedFor !== cramped) {
    setPanelFor(pages.on)
    setCrampedFor(cramped)
    setPanelShown(panel.open)
    setWideShown(panel.open && panel.wide)
  }
  // Where the panel stood just before there was no room for the chat beside it, or room again.
  const panelLeft = useRef<number | null>(null)
  const crampedWas = useRef(cramped)
  useLayoutEffect(() => {
    panelSliding.current?.()
    panelSliding.current = null
    const root = shell.current
    root?.style.removeProperty('--yl-panel-now')
    root?.style.removeProperty('--yl-main-now')
    const column = panelColumn.current
    const slide = column?.firstElementChild as HTMLElement | null | undefined
    slide?.style.removeProperty('width')
    const turned = crampedWas.current !== cramped
    crampedWas.current = cramped
    const left = panelLeft.current
    const railBox = rail.current?.getBoundingClientRect()
    if (!turned || left === null || !root || !railBox || !kept.open || kept.wide) return
    if (reducedMotion() || document.hidden) return
    // It goes over the chat from there, or gives it back, as with Hide chat (setWide).
    const inset = cssPx('--nd-card-inset', 8)
    // Where it ends goes along with the window's edge, which may still be on the move.
    const end = () => {
      if (cramped) return railGoes.current ? 0 : inset
      const room = window.innerWidth - (railGoes.current ? railWidth() : 0)
      return room - Math.max(PANEL_WIDTH.min, Math.min(panel.width, room - 460)) - inset
    }
    const from = Math.max(0, left - railBox.right)
    const frame = (k: number) =>
      root.style.setProperty('--yl-main-now', `${snap(from + (end() - from) * k)}px`)
    frame(0)
    if (!cramped) setWideShown(true)
    panelSliding.current = tween(0, 1, WIDE_MS, easePanelIn, frame, () => {
      panelSliding.current = null
      root.style.removeProperty('--yl-main-now')
      if (!cramped) flushSync(() => setWideShown(false))
    })
  }, [pages.on, cramped])

  const cssPx = (name: string, fallback: number) =>
    parseFloat(getComputedStyle(shell.current!).getPropertyValue(name)) || fallback
  const railWidth = () => cssPx('--nd-rail-w', RAIL_WIDTH)
  /** The room the sidebar takes with the panel open beside the page, or not. */
  const railAfter = (panelBeside: boolean) => {
    const rail = railWidth()
    const panelRoom = panelBeside ? PANEL_WIDTH.min : 0
    return railKept && railFits({ room: window.innerWidth, rail }, panelRoom) ? rail : 0
  }
  const lookedAt = useRef(false)
  useLayoutEffect(() => {
    const look = () => {
      // As the window comes up, it is simply how it is.
      panelLeft.current = lookedAt.current
        ? (panelColumn.current?.getBoundingClientRect().left ?? null)
        : null
      lookedAt.current = true
      const now = roomIn({ room: window.innerWidth, rail: railWidth() }, PANEL_WIDTH.min, railKept)
      // Most steps of a drag change none of it, and draw nothing.
      setRoomFor((was) =>
        was.panel === now.panel && was.rail === now.rail && was.between === now.between ? was : now,
      )
    }
    look()
    window.addEventListener('resize', look)
    return () => window.removeEventListener('resize', look)
  }, [railKept])

  const setRail = (open: boolean) => {
    window.clearTimeout(peekTimer.current)
    if (pinning.current) return
    // No room for it beside the page: over it, and away again. What the person has is kept.
    if (tight) return open ? holdPeek() : hidePeek()
    if (!open && heldNow.current) return hidePeek()
    setRailKept(open)
    if (open && peek) return pinPeek()
    slideRail(open)
  }

  // Where the sidebar is, or is on its way to.
  const railGoes = useRef(railOpen)
  /** The panel comes or goes, and the sidebar with it: off in the same frame, so that the page
      between them only ever gets narrower, or wider. */
  const slideRailWith = (railTo: number, pace: Pace) => {
    const open = railTo > 0
    if (!peek && open !== railOpen) slideRail(open, pace)
  }

  const slideRail = (open: boolean, pace: Pace | null = DRAWER) => {
    railGoes.current = open
    // It was on its way from over the page into its place: what that would have ended ends here.
    if (pinning.current) {
      pinning.current = false
      peekAt.current = 0
      setPeek(false)
      PEEK_VARS.forEach((name) => shell.current?.style.removeProperty(name))
    }
    const root = shell.current
    const aside = rail.current
    if (!root || !aside) return
    sliding.current?.()
    const full = railWidth()
    const inset = cssPx('--nd-card-inset', 8)
    const from = aside.getBoundingClientRect().width
    const to = open ? full : 0
    const frame = (w: number) => {
      const k = w / full
      root.style.setProperty('--nd-rail-now', `${snap(w)}px`)
      root.style.setProperty('--nd-card-left', `${snap(inset * (1 - k))}px`)
      root.style.setProperty('--nd-rail-fade', `${railFade(k)}`)
    }
    const done = () => {
      sliding.current = null
      SLIDE_VARS.forEach((name) => root.style.removeProperty(name))
      if (open) root.style.removeProperty('--nd-rail-now')
    }
    if (!pace || reducedMotion() || document.hidden) {
      frame(to)
      done()
      return
    }
    const duration = Math.max(140, (pace.ms * Math.abs(to - from)) / full)
    sliding.current = tween(from, to, duration, pace.ease, frame, done)
  }

  const peekFrame = (p: number) => {
    peekAt.current = p
    const shift = snap(-(railWidth() + PEEK_HIDE) * (1 - p))
    shell.current?.style.setProperty('--nd-peek-x', `${shift}px`)
    shell.current?.style.setProperty('--nd-peek-p', `${p}`)
  }

  const runPeek = (to: number, done?: () => void) => {
    peeking.current?.()
    peeking.current = null
    const from = peekAt.current
    const finish = () => {
      peeking.current = null
      done?.()
    }
    if (reducedMotion() || from === to) {
      peekFrame(to)
      finish()
      return
    }
    const duration = Math.max(60, (to > from ? PEEK_IN_MS : PEEK_OUT_MS) * Math.abs(to - from))
    peeking.current = tween(
      from,
      to,
      duration,
      to > from ? easePeekIn : easePeekOut,
      peekFrame,
      finish,
    )
  }

  const showPeek = () => {
    window.clearTimeout(peekTimer.current)
    if (railOpen || sliding.current || pinning.current) return
    peekFrame(peekAt.current)
    setPeek(true)
    runPeek(1)
  }

  const hold = (on: boolean) => {
    heldNow.current = on
    setHeld(on)
  }

  const holdPeek = () => {
    // Asked for while it was still folding away.
    if (sliding.current) {
      sliding.current()
      sliding.current = null
      SLIDE_VARS.forEach((name) => shell.current?.style.removeProperty(name))
      shell.current?.style.setProperty('--nd-rail-now', '0px')
    }
    hold(true)
    showPeek()
  }

  /** What was asked for in the sidebar over the page has come up: it makes way for it. */
  const letGo = () => {
    if (heldNow.current) hidePeek()
  }

  const hidePeek = () => {
    window.clearTimeout(peekTimer.current)
    if (pinning.current) return
    hold(false)
    runPeek(0, () => {
      flushSync(() => setPeek(false))
      PEEK_VARS.forEach((name) => shell.current?.style.removeProperty(name))
    })
  }

  const peekBusy = () => {
    if (document.querySelector('.nd-dd, .nd-menu, dialog[open]')) return true
    const focused = document.activeElement
    return Boolean(focused && rail.current?.contains(focused) && focused.matches('input, textarea'))
  }

  const lingerThenHide = () => {
    window.clearTimeout(peekTimer.current)
    const check = () => {
      if (hovering.current || heldNow.current) return
      if (peekBusy()) {
        peekTimer.current = window.setTimeout(check, 250)
        return
      }
      hidePeek()
    }
    peekTimer.current = window.setTimeout(check, PEEK_LINGER_MS)
  }

  const enterPeek = () => {
    hovering.current = true
    window.clearTimeout(peekTimer.current)
  }

  const leavePeek = () => {
    hovering.current = false
    lingerThenHide()
  }

  const pinPeek = () => {
    const root = shell.current
    if (!root) return
    peeking.current?.()
    peeking.current = null
    pinning.current = true
    railGoes.current = true
    hold(false)
    const full = railWidth()
    const inset = cssPx('--nd-card-inset', 8)
    const fromShift = parseFloat(root.style.getPropertyValue('--nd-peek-x')) || 0
    const frame = (q: number) => {
      root.style.setProperty('--nd-rail-now', `${snap(full * q)}px`)
      root.style.setProperty('--nd-card-left', `${snap(inset * (1 - q))}px`)
      root.style.setProperty('--nd-peek-k', `${1 - q}`)
      root.style.setProperty('--nd-peek-inset', `${snap(PEEK_INSET * (1 - q))}px`)
      root.style.setProperty('--nd-peek-x', `${snap(fromShift * (1 - q))}px`)
    }
    const done = () => {
      sliding.current = null
      pinning.current = false
      peekAt.current = 0
      flushSync(() => setPeek(false))
      ;[...PEEK_VARS, ...SLIDE_VARS, '--nd-rail-now'].forEach((name) =>
        root.style.removeProperty(name),
      )
    }
    if (reducedMotion()) {
      frame(1)
      done()
      return
    }
    sliding.current = tween(0, 1, DRAWER_MS, easeDrawer, frame, done)
  }

  // Room for the sidebar again, or none any more. Another tab's panel folds it or gives it back at
  // once, as that panel comes up.
  const tightWas = useRef<{ tight: boolean; on: string } | null>(null)
  useLayoutEffect(() => {
    const was = tightWas.current
    tightWas.current = { tight, on: pages.on }
    if (!was) {
      if (!railOpen) shell.current?.style.setProperty('--nd-rail-now', '0px')
      return
    }
    if (was.tight === tight) return
    // Room again, for someone who has it closed: what was brought over the page goes.
    if (!railKept) return tight ? undefined : queueMicrotask(letGo)
    if (railGoes.current === !tight) return
    const pace = was.on === pages.on ? DRAWER : null
    if (tight) return slideRail(false, pace)
    window.clearTimeout(peekTimer.current)
    if (peek) pinPeek()
    else slideRail(true, pace)
  }, [tight, pages.on])
  // Another tab came up, by a key or a menu: the sidebar makes way for it, too. (Both after the
  // commit: without motion it is gone in the same step, which React does not do inside one.)
  useEffect(() => queueMicrotask(letGo), [pages.on])

  // Over the page it goes as a menu does: with a press beside it.
  useEffect(() => {
    if (!held) return
    const onPress = (e: PointerEvent) => {
      const at = e.target as Element
      if (rail.current?.contains(at) || at.closest('.nd-toggle') || peekBusy()) return
      hidePeek()
    }
    // A press in the Browser's page is told to that page alone; the window hears it lost the focus.
    const onBlur = () => {
      if (document.activeElement?.localName === 'webview') hidePeek()
    }
    document.addEventListener('pointerdown', onPress, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('blur', onBlur)
    }
  })

  useEffect(() => {
    if (!peek) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || peekBusy()) return
      // Spent on the sidebar: it stops no agent (ChatView).
      e.preventDefault()
      // The focus doesn't go with it.
      if (rail.current?.contains(document.activeElement))
        shell.current?.querySelector<HTMLElement>('.nd-toggle')?.focus()
      hidePeek()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const [search, setSearch] = useState<'open' | 'closing' | null>(null)
  const [searchRun, setSearchRun] = useState(0)
  // The project's own scripts, among the palette's actions.
  const { path: folderPath } = useFolder()
  const scripts = useScripts(folderPath, search === 'open')
  const [editor] = useEditors(search === 'open')
  const searchTimer = useRef(0)
  const workspace = useWorkspace()
  const newProject = useNewProject()
  const closeSearch = () => {
    setSearch('closing')
    window.clearTimeout(searchTimer.current)
    searchTimer.current = window.setTimeout(() => setSearch(null), 140)
  }
  const openSearch = () => {
    if (search === 'open') return closeSearch()
    window.clearTimeout(searchTimer.current)
    letGo()
    setSearchRun((run) => run + 1)
    setSearch('open')
  }

  // A page asked for by name (a chat chosen, a notification, the palette) comes into view: with
  // the chat hidden the right panel lies over it, and it looked as if nothing had happened.
  const show = (change: (was: Pages) => Pages) => {
    if (panel.open && panel.wide && change(pages).on === pages.on) setWide(false)
    letGo()
    setPages((was) => inView(change(was), cramped))
  }

  const go = (page: string) => {
    if (page === 'new-project') {
      letGo()
      return openNewProject()
    }
    show((was) => goTo(was, page))
  }

  const inTab = (page: string, last = false) =>
    show((was) =>
      was.tabs.some((tab) => tab.page === page) ? goTo(was, page) : openTab(was, page, last),
    )

  // The shown page's chat box; none while the first-run sheet is up on it (it keeps the focus).
  const focusBox = () =>
    requestAnimationFrame(() => shownChatBox(shell.current)?.focus({ preventScroll: true }))
  // Folders dropped on the window became projects (or were some): a new chat in the first one.
  // The files among them go to the chat box that is up then, once it is drawn.
  const attachShown = (files: File[], frames = 12): void => {
    if (giveFiles(shownChatBox(shell.current), files) || !frames) return
    requestAnimationFrame(() => attachShown(files, frames - 1))
  }
  const folderDrop = useFolderDrop((project, files) => {
    if (project !== undefined) {
      // At once: until New chat is drawn, the box that is up is the last page's, and the files
      // would be put into that chat.
      flushSync(() => {
        closeSettings()
        go('new-chat')
      })
      focusBox()
    } else if (!shownChatBox(shell.current)) return false
    if (files.length) attachShown(files)
    return true
  })
  // What a page opened from the palette or as a new tab types into (a Browser tab's address
  // field, a chat's box) takes the focus once it is drawn, which can take a few frames; the
  // palette may still hold the focus while it slides away, so the focus moves unless the
  // person already typed elsewhere.
  const focusShown = (
    find: (root: ParentNode | null | undefined) => HTMLElement | null,
    may = () => mayMoveFocus(document, document.querySelector('.yl-pal')),
    frames = 12,
  ): void => {
    requestAnimationFrame(() => {
      const field = find(shell.current)
      if (!field) {
        if (frames > 0) focusShown(find, may, frames - 1)
        return
      }
      if (may()) field.focus({ preventScroll: true })
    })
  }
  const focusAddress = () => focusShown(shownAddress)
  // The panel's Browser opened by the person, with no page yet: its address takes the typing, as
  // a Terminal's prompt does, unless the focus went somewhere else meanwhile.
  const focusPanelAddress = () => {
    const from = document.activeElement
    const still = () => {
      const now = document.activeElement
      return !now || now === from || now === document.body
    }
    focusShown(emptyPanelAddress, still, 60)
  }

  const closePage = (id: string) => {
    const tab = pages.tabs.find((one) => one.id === id)
    if (!tab) return
    let next = closeTab(pages, id)
    if (
      tab.page === 'profile' &&
      id === pages.on &&
      before &&
      next.tabs.some((one) => one.id === before)
    )
      next = { ...next, on: before }
    setPages(next)
  }

  // Ctrl+W and the palette's Close tab: the tab that comes to the front takes the typing (its
  // chat box, its address field; a Terminal's prompt takes it itself), as a new tab does.
  // Without it the focus fell to <body> and what was typed next went nowhere. Settings, up over
  // the window, goes first.
  const closeShown = () => {
    if (settingsOpen) return closeSettings()
    closePage(pages.on)
    focusShown(shownField)
  }

  /** The tab closed last, back in its place and in front (its chat's box takes the typing). */
  const reopened = () => reopenTab(pages, isGoneChat)
  const reopen = () => {
    if (reopened() === pages) return
    show((was) => reopenTab(was, isGoneChat))
    focusShown(shownField)
  }

  // Settings is a pop-up over the window. The section it shows is kept while the app runs: by the
  // key, the sidebar or the profile menu it is where the user left it. A place that names a
  // section (`run` goes up) goes there; a new start opens General.
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Once it was open it stays, hidden: what was typed in it is there again.
  const settingsMade = useRef(false)
  if (settingsOpen) settingsMade.current = true
  const settingsSheet = useLinger(
    settingsOpen ? SETTINGS_UP : NOTHING_UP,
    String,
    SETTINGS_OUT_MS,
  )[0]
  const [settingsAt, setSettingsAt] = useState<{ section: SettingsSection; run: number }>({
    section: 'general',
    run: 0,
  })
  const keepSettingsSection = useCallback(
    (section: SettingsSection) =>
      setSettingsAt((was) => (was.section === section ? was : { ...was, section })),
    [],
  )
  const openSettings = (section?: SettingsSection) => {
    if (section) setSettingsAt((was) => ({ section, run: was.run + 1 }))
    if (settingsOpen) return
    letGo()
    settingsOpener.current = document.activeElement
    setSettingsOpen(true)
  }
  useEffect(() => onSettingsAsk((section) => openSettings(section)))
  useEffect(() =>
    onHomeEditAsk(() => {
      closeSettings()
      go('new-chat')
    }),
  )
  // Settings › General's ask to see the first start's steps again: they come up on New chat.
  const onboardAsked = useOnboardAsked()
  const onboardSeen = useRef(onboardAsked)
  useEffect(() => {
    if (onboardAsked === onboardSeen.current) return
    onboardSeen.current = onboardAsked
    setSettingsOpen(false)
    go('new-chat')
  })
  const openProfile = () => {
    if (active === 'profile') return
    if (kept.open && kept.wide) setWide(false)
    setBefore(pages.on)
    inTab('profile', true)
  }
  useEffect(() => onPullRequestAsk(() => inTab('pull-requests')))
  // The focus goes back to what opened it, or to the shown page's chat box.
  const closeSettings = () => {
    if (!settingsOpen) return
    setSettingsOpen(false)
    const sheet = document.querySelector('.f-set')
    requestAnimationFrame(() => {
      const now = document.activeElement
      if (now && now !== document.body && !sheet?.contains(now)) return
      afterSettings(settingsOpener.current, shell.current)?.focus({ preventScroll: true })
      settingsOpener.current = null
    })
  }
  // Another page is asked for from it, or by a key: it makes way.
  const settingsOver = useRef(pages.on + active)
  useEffect(() => {
    if (settingsOver.current === pages.on + active) return
    settingsOver.current = pages.on + active
    setSettingsOpen(false)
  }, [pages.on, active])

  // The panel grows for a page and gives the room back after it, from its own edge: what is in it
  // is as wide as it will be from the start, so a page is not laid out again with every frame.
  const glides = useRef(false)
  const panelBefore = useRef({ on: pages.on, open: panel.open, inBrowser, width: panel.width })
  useLayoutEffect(() => {
    const was = panelBefore.current
    panelBefore.current = { on: pages.on, open: panel.open, inBrowser, width: panel.width }
    const asked = glides.current
    glides.current = false
    if (was.on !== pages.on || !was.open || !panel.open) return
    if (was.inBrowser === inBrowser && !asked) return
    const root = shell.current
    const slide = panelColumn.current?.firstElementChild as HTMLElement | null | undefined
    const card = slide?.querySelector<HTMLElement>('.yl-panel__card')
    if (!root || !slide || !card || panel.wide || wideShown) return
    if (root.style.getPropertyValue('--yl-main-now')) return
    panelSliding.current?.()
    panelSliding.current = null
    const inset = cssPx('--nd-card-inset', 8)
    const fit = (width: number) =>
      Math.max(
        PANEL_WIDTH.min,
        Math.min(width, window.innerWidth - (railOpen ? railWidth() : 0) - 460),
      )
    const midway = parseFloat(root.style.getPropertyValue('--yl-panel-now'))
    root.style.removeProperty('--yl-panel-now')
    slide.style.width = ''
    const from = Number.isNaN(midway) ? fit(was.width) + inset : midway
    // Where it ends goes along with the window's edge.
    const end = () => fit(panel.width) + inset
    if (reducedMotion() || document.hidden || Math.abs(end() - from) < 1) return
    const loose = () => {
      root.style.removeProperty('--yl-panel-now')
      slide.style.width = ''
      delete card.dataset['glides']
    }
    slide.style.width = '100%'
    card.style.setProperty('--yl-pane-was', `${from - inset}px`)
    card.style.setProperty('--yl-pane-is', `${end() - inset}px`)
    card.dataset['glides'] = ''
    const frame = (k: number) =>
      root.style.setProperty('--yl-panel-now', `${snap(from + (end() - from) * k)}px`)
    const stop = tween(0, 1, WIDE_MS, easePanelIn, frame, () => {
      panelSliding.current = null
      loose()
    })
    panelSliding.current = () => {
      stop()
      delete card.dataset['glides']
    }
    // For the measures above the chat was laid out as wide as it ends up. Wider, it ends sooner, and
    // the browser pulled a view at its end up by as much.
    keepViews()
  }, [pages.on, panel.open, panel.wide, inBrowser, panel.width])

  const setPanelOpen = (open: boolean, change: Partial<TabPanel> = {}) => {
    keepPanel({ ...change, open, wide: false })
    const root = shell.current
    const column = panelColumn.current
    if (!root || !column) return
    // Closed by its key with the typing in it: that goes on in the page's own box, or the next
    // words went nowhere.
    if (!open && column.contains(document.activeElement))
      focusShown(shownField, () => mayMoveFocus(document, column))
    panelSliding.current?.()
    // As wide as for what it opens with, which is measured here before React has written it.
    if (open) {
      const pane = change.pane === undefined ? kept.pane : change.pane
      root.style.setProperty('--yl-panel-w', `${paneWidth(widths, pane)}px`)
    }
    // Where the sidebar folds for it, or comes back as it goes, the panel is laid out from the start
    // as it ends up: its page is not made anew in every frame.
    const railTo = railAfter(open)
    // On its way over the chat, or back: it goes on from where it is.
    const midway = root.style.getPropertyValue('--yl-main-now')
      ? column.getBoundingClientRect().width
      : null
    root.style.removeProperty('--yl-main-now')
    if (open) setPanelShown(true)
    const slide = column.firstElementChild as HTMLElement | null
    if (slide) slide.style.width = ''
    // Over the chat, where there is no room beside it: as wide as all that is left of the window.
    const over = open && cramped
    const inset = cssPx('--nd-card-inset', 8)
    if (over && slide) {
      const rest = window.innerWidth - (rail.current?.getBoundingClientRect().width ?? 0)
      slide.style.width = `${rest - (railOpen ? 0 : inset)}px`
    } else if (open && slide) {
      const pane = change.pane === undefined ? kept.pane : change.pane
      const room = window.innerWidth - railTo - 460
      slide.style.width = `${Math.max(PANEL_WIDTH.min, Math.min(paneWidth(widths, pane), room)) + inset}px`
    }
    const full = slide?.getBoundingClientRect().width ?? 0
    const from = midway ?? column.getBoundingClientRect().width
    const to = open ? full : 0
    const frame = (w: number) => root.style.setProperty('--yl-panel-now', `${snap(w)}px`)
    if (!open && slide) slide.style.width = `${full}px`
    if (!open && wideShown && slide) {
      frame(from)
      flushSync(() => setWideShown(false))
    }
    const done = () => {
      panelSliding.current = null
      root.style.removeProperty('--yl-panel-now')
      if (slide) slide.style.width = ''
      if (over) flushSync(() => setWideShown(true))
      if (!open) setPanelShown(false)
    }
    frame(from)
    if (reducedMotion() || !full) {
      frame(to)
      done()
      return
    }
    const pace = open ? WITH_PANEL_IN : WITH_PANEL_OUT
    const duration = Math.max(140, (pace.ms * Math.abs(to - from)) / full)
    slideRailWith(railTo, pace)
    panelSliding.current = tween(from, to, duration, pace.ease, frame, done)
  }

  const toggleRightPanel = () => setPanelOpen(!panel.open)

  // Something in the panel leads to its place in the chat (a subagent's row): where the panel lies
  // over the chat, it makes way, or the chat would go there unseen.
  const jumpAsk = useJumpAsk(chat ?? '')
  useEffect(() => {
    if (jumpAsk) setWide(false)
  }, [jumpAsk])

  // A new tab: New chat (its key, the strip's +), or another kind the palette offers.
  const newTab = (page = 'new-chat') => {
    if (kept.open && kept.wide) setWide(false)
    letGo()
    setPages((was) => openTab(was, page))
    if (page === 'new-chat') focusBox()
    else if (page === 'browser') focusAddress()
  }

  // A tab asked for elsewhere (the Browser pane's Open in a tab, a link's menu): it opens
  // after the one up and comes up, as a new tab does.
  const openAsked = useRef<(ask: TabAsk) => void>(() => {})
  useEffect(() => {
    openAsked.current = ({ page, state }) => {
      if (!kindOf(page)) return
      // A chat that has a tab comes up in that one, in view also where the panel lies over it.
      if (chatOf(page) && pages.tabs.some((tab) => tab.page === page))
        return show((was) => goTo(was, page))
      if (kept.open && kept.wide) setWide(false)
      setPages((was) => openTab(was, page, false, state))
    }
  })
  useEffect(() => onTabAsk((ask) => openAsked.current(ask)), [])
  // A link's native menu, Open in Tab: the page in a Browser tab, in the user's session.
  useEffect(() => {
    const hear = (event: MessageEvent) => {
      const url = linkTabOf(event)
      if (url) openAsked.current({ page: 'browser', state: { url, session: 'user' } })
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [])

  const showPane = (tab: TabId) => {
    if (tab !== panel.pane) keepPanel({ pane: tab })
  }

  const openTool = (tool: PaneId, another = false, tab?: TabId) => {
    const pane = tab ?? tabForTool(panel.tabs, tool, another)
    const tabs = panel.tabs.includes(pane) ? panel.tabs : [...panel.tabs, pane]
    if (panel.open) keepPanel({ tabs, pane })
    else setPanelOpen(true, { tabs, pane })
  }

  /** A tool opened by the person (its key, the panel's list, the palette), not by a link or an
      agent that needs it. */
  const pickTool = (tool: PaneId, another = false) => {
    openTool(tool, another)
    if (tool === 'browser') focusPanelAddress()
  }

  const closeTool = (tab: TabId) => {
    const { on } = pages
    const close = () =>
      setPages((was) => {
        const had = was.tabs.find((one) => one.id === on)?.panel ?? SHUT
        const at = had.tabs.indexOf(tab)
        const tabs = had.tabs.filter((one) => one !== tab)
        const pane = had.pane === tab ? (tabs[at] ?? tabs[at - 1] ?? null) : had.pane
        return withPanel(was, on, { tabs, pane })
      })
    if (askToClose(paneKey(on, tab), close)) showPane(tab)
    else close()
  }

  const toolKey = (tool: PaneId) => {
    if (panel.open && panel.pane && toolOfTab(panel.pane) === tool) setPanelOpen(false)
    else pickTool(tool)
  }

  /**
   * Dragging the gap between the cards resizes the panel: its width follows the pointer
   * (held between the panel's least and the dashboard's), and is kept when you let go.
   * Double-click puts it back.
   */
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const root = shell.current
    const slide = panelColumn.current?.firstElementChild as HTMLElement | null
    if (!root || !slide) return
    e.preventDefault()
    panelSliding.current?.()
    panelSliding.current = null
    root.style.removeProperty('--yl-panel-now')
    slide.style.width = ''
    const grip = e.currentTarget
    grip.setPointerCapture(e.pointerId)
    const inset = cssPx('--nd-card-inset', 8)
    const startX = e.clientX
    const startW = slide.getBoundingClientRect().width - inset
    const room = window.innerWidth - (rail.current?.getBoundingClientRect().width ?? 0) - 460
    const most = Math.max(PANEL_WIDTH.min, Math.min(PANEL_WIDTH.max, room))
    let width = startW
    root.dataset['resizing'] = ''
    const move = (ev: PointerEvent) => {
      width = Math.round(Math.min(most, Math.max(PANEL_WIDTH.min, startW + startX - ev.clientX)))
      root.style.setProperty('--yl-panel-w', `${width}px`)
    }
    const up = () => {
      delete root.dataset['resizing']
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', up)
      grip.removeEventListener('pointercancel', up)
      // A press that moved nothing chose nothing.
      if (width !== startW) keepWidth(width)
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', up)
  }

  const findMessages = async (query: string): Promise<PaletteItem[]> => {
    const hits = await searchMessages(query)
    return hits.flatMap((hit, at) => {
      const where = chats.find((one) => one.id === hit.chat)
      if (!where) return []
      return [
        {
          // A chat that is not loaded names no item: its hits are told apart by their own name,
          // or by their place.
          id: `m:${hit.chat}:${hit.result ?? at}`,
          group: 'Messages' as const,
          label: hit.text,
          detail: where.title || 'New chat',
          icon: hit.who === 'you' ? <YouIcon /> : <ChatIcon />,
          run: () => {
            go(`chat:${hit.chat}`)
            askFind(hit.chat, query, hit.item, hit.turn)
          },
        },
      ]
    })
  }

  const feedback = useCanSendFeedback()
  const searchItems = (): PaletteItem[] => {
    const here = chat ? chats.find((one) => one.id === chat) : undefined
    const fresh = () => {
      go('new-chat')
      focusBox()
    }
    const actions: (Omit<PaletteItem, 'group'> | false)[] = [
      { id: 'new-chat', label: 'New chat', icon: <NewChatIcon />, run: fresh },
      {
        id: 'new-tab',
        label: 'New tab',
        keys: keys('newTab', `${NEW_TAB_KEYS}  or  ${NEW_CHAT_KEYS}`),
        icon: <NewTabIcon />,
        run: () => newTab(),
      },
      {
        id: 'new-browser-tab',
        label: 'New Browser tab',
        icon: <BrowserIcon />,
        run: () => newTab('browser'),
      },
      {
        id: 'new-terminal-tab',
        label: 'New Terminal tab',
        icon: <TerminalIcon />,
        run: () => newTab('terminal'),
      },
      pages.tabs.length > 1 && {
        id: 'close-tab',
        label: 'Close tab',
        keys: keys('closeTab', MAC ? '⌘W' : 'Ctrl W'),
        icon: <CloseIcon />,
        run: closeShown,
      },
      reopened() !== pages && {
        id: 'reopen-tab',
        label: 'Reopen closed tab',
        keys: keys('reopenTab', REOPEN_TAB_KEYS),
        icon: <NewTabIcon />,
        run: reopen,
      },
      here !== undefined && {
        id: 'message-index',
        label: 'Go to a message…',
        keys: INDEX_KEYS,
        icon: <YouIcon />,
        run: () => openIndex(here.id),
      },
      here !== undefined &&
        canStop(here) && {
          id: 'stop',
          label: 'Stop the agent',
          keys: MAC ? '⌘.' : 'Ctrl .',
          icon: <StopIcon />,
          run: () => stopChat(here.id),
        },
      {
        id: 'new-project',
        label: 'New project…',
        icon: <NewProjectIcon />,
        run: () => openNewProject(),
      },
      {
        id: 'pull-requests',
        label: 'Pull requests',
        icon: <PullRequestIcon />,
        run: () => go('pull-requests'),
      },
      {
        id: 'waiting',
        label: WAITING_WORDS.title,
        keys: keys('waiting', WAITING_KEYS),
        icon: <WaitingIcon />,
        run: () => inTab('waiting'),
      },
      {
        id: 'open-folder',
        label: 'Open folder…',
        icon: <FolderOpenIcon />,
        run: () => void openFolder().then((opened) => opened && fresh()),
      },
      editor !== undefined &&
        folderPath !== null && {
          id: 'editor',
          label: `Open in ${editor.name}`,
          detail: placeName(folderPath),
          keys: keys('editor', EDITOR_KEYS),
          icon: <EditorIcon editor={editor} />,
          run: () => void openInEditor({ root: folderPath }),
        },
      {
        id: 'settings',
        label: 'Settings',
        keys: keys('settings', MAC ? '⌘,' : 'Ctrl ,'),
        icon: <SettingsIcon />,
        run: openSettings,
      },
      ...paletteActions(feedback),
      {
        id: 'appearance',
        label: shownLook() === 'dark' ? 'Light appearance' : 'Dark appearance',
        icon: <AppearanceIcon />,
        run: toggleLook,
      },
      {
        id: 'sidebar',
        label: railUp ? 'Close sidebar' : 'Open sidebar',
        keys: keys('sidebar', SIDEBAR_KEYS),
        icon: <CloseSidebarIcon />,
        run: () => setRail(!railUp),
      },
      {
        id: 'panel',
        label: panel.open ? 'Close right panel' : 'Open right panel',
        keys: keys('panel', RIGHT_PANEL_KEYS),
        icon: <RightPanelIcon />,
        run: toggleRightPanel,
      },
      panel.open && {
        id: 'wide',
        label: panel.wide ? 'Show chat' : 'Hide chat',
        keys: keys('wide', WIDE_KEYS),
        icon: <HideChatIcon />,
        run: () => setWide(!panel.wide),
      },
      ...panelTools().map((tool) => ({
        id: `tool:${tool.id}`,
        label: tool.label,
        keys: keys(`tool:${tool.id}`, tool.keys),
        icon: <tool.icon />,
        run: () => pickTool(tool.id),
      })),
      ...scripts.map((script) => ({
        id: `run:${script.run}`,
        label: `Run ${script.name}`,
        detail: script.does ?? script.run,
        icon: <PlayIcon />,
        quiet: true,
        run: () => {
          if (folderPath) askRun(folderPath, script)
          openTool('terminal')
        },
      })),
    ]
    return [
      ...latestChats(chats).map((one) => {
        // With the sign it has in the sidebar, and the words a side chat has for it.
        const row = listed(one)
        const now = row.status === 'waiting' ? 'needs you' : isGoing(row) ? 'working' : ''
        return {
          id: `chat:${one.id}`,
          group: 'Chats' as const,
          label: one.title || 'New chat',
          detail: [placeName(one.cwd), now].filter(Boolean).join(' · '),
          icon: now ? <Mark status={row.status} id={one.id} agent={one.agent} /> : <ChatIcon />,
          // Put away: found by its name, not among the latest.
          ...(one.archived || one.snoozed !== undefined ? { quiet: true } : {}),
          run: () => {
            go(`chat:${one.id}`)
            focusShown(shownChatBox)
          },
        }
      }),
      ...[NO_FOLDER, ...allProjects(workspace.opened)]
        .filter((project, at, all) => all.findIndex((one) => one.id === project.id) === at)
        .map((project) => ({
          id: `project:${project.id}`,
          group: 'Projects' as const,
          label: project.name,
          detail: project.path,
          icon: project.id === NO_FOLDER.id ? <NoFolderIcon /> : <FolderIcon />,
          run: () => {
            switchProject(project.id, project.main)
            if (project.opened) void refreshProject(project.id, true)
            fresh()
          },
        })),
      ...actions
        .filter((one) => one !== false)
        .map((one) => ({ ...one, id: `action:${one.id}`, group: 'Actions' as const })),
    ]
  }

  // Where the user was last: what had the focus can go (a page that closed itself, a bar that
  // folded away), and the keys still mean the panel then.
  const lastInPanel = useRef(false)
  // The panel is each tab's own: another tab's tools stay mounted in it, inert, and one of them
  // can still hold the focus right after the switch.
  const shownFocus = () => {
    const at = document.activeElement
    return !at || at === document.body || at.closest('[inert]') ? null : at
  }
  useEffect(() => {
    const note = (e: Event) => {
      lastInPanel.current = panelColumn.current?.contains(e.target as Node) ?? false
    }
    document.addEventListener('focusin', note)
    document.addEventListener('pointerdown', note, true)
    return () => {
      document.removeEventListener('focusin', note)
      document.removeEventListener('pointerdown', note, true)
    }
  }, [])
  useEffect(() => {
    lastInPanel.current = panelColumn.current?.contains(shownFocus()) ?? false
  }, [pages.on])

  /** Settings, up over all of it; the tool of the right panel while the focus is in it, else the
      tab; `last`: with one tab, which stays, the tool all the same. */
  const closeOne = (last = false) => {
    if (settingsOpen) return closeSettings()
    const at = shownFocus()
    const inPanel = at ? panelColumn.current?.contains(at) : lastInPanel.current
    const alone = pages.tabs.length < 2
    if (panel.open && panel.pane && (inPanel || panel.wide || (last && alone)))
      closeTool(panel.pane)
    else if (!alone) closeShown()
  }

  // The keys below also work while a Browser page has the focus.
  useEffect(() => windowKeysFromPages(windowChords(keys.choices)), [keys])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      // A key the person chose acts as the one its shortcut comes with (appKeys.ts).
      const e = ownPress(event)
      if (!e) {
        // Nothing here, and nothing of the system's either: ⌘W closes the window on a Mac. There
        // ⌃ and a letter stays the text's (⌃B is a step back).
        if (!MAC || event.metaKey) event.preventDefault()
        return
      }
      const tool = paneForKey(e)
      if (tool) {
        e.preventDefault()
        toolKey(tool)
        return
      }
      const chatHidden = panel.open && panel.wide
      if (e.key === 'Tab' && e.ctrlKey && !e.metaKey && !e.altKey) {
        if (chatHidden || pages.tabs.length < 2) return
        e.preventDefault()
        const at = pages.tabs.findIndex((tab) => tab.id === pages.on)
        const to = (at + (e.shiftKey ? -1 : 1) + pages.tabs.length) % pages.tabs.length
        setPages({ ...pages, on: pages.tabs[to]!.id })
        return
      }
      if ((MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const key = e.key.toLowerCase()
        const place = /^Digit[1-9]$/.test(e.code) ? Number(e.code.slice(5)) : 0
        // New tab's key, and New chat's: most chat and editor apps use it for a new chat.
        if (key === 't' || key === 'n') {
          e.preventDefault()
          newTab()
          return
        }
        if (key === 'w') {
          // One press closes one thing: the repeats of a held key (also of one that just closed
          // a Browser pop-up window, whose focus then falls to this window) close nothing more.
          if (e.repeat) {
            e.preventDefault()
            return
          }
          // The last tab stays, and the key must not close the window either.
          e.preventDefault()
          closeOne()
          return
        }
        if (place && !chatHidden) {
          const tab = pages.tabs[place - 1]
          if (!tab) return
          e.preventDefault()
          setPages({ ...pages, on: tab.id })
          return
        }
      }
      if (isWaitingKey(e)) {
        e.preventDefault()
        // The overview of what waits: up, or closed when it's up.
        const on = pages.tabs.find((tab) => tab.id === pages.on)
        if (on?.page === 'waiting') closePage(on.id)
        else inTab('waiting')
        return
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === '/') {
        e.preventDefault()
        openSettings('shortcuts')
        return
      }
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey) return
      if (e.altKey) {
        // TasteCode's: AltGr arrives as Ctrl+Alt on Windows; AltGr+E types €, it hides nothing.
        if (typesCharacter(e, MAC)) return
        if (e.code === 'KeyB') {
          e.preventDefault()
          toggleRightPanel()
        } else if (e.code === 'KeyE' && panel.open) {
          e.preventDefault()
          setWide(!panel.wide)
        } else if (e.code === 'KeyT') {
          // Held down, it brings back one tab, as the key that closes one closes one.
          e.preventDefault()
          if (!e.repeat) reopen()
        }
        return
      }
      const key = e.key.toLowerCase()
      if (key === 'b') {
        e.preventDefault()
        setRail(!railUp)
      } else if (key === 'k') {
        e.preventDefault()
        openSearch()
      } else if (key === 'o' && host.available) {
        // The folder in view in the person's code editor; held down, it opens once.
        e.preventDefault()
        if (e.repeat) return
        if (folderPath) void openInEditor({ root: folderPath })
        // None in view: the folder to work in is chosen first, as in Search.
        else
          void openFolder().then((opened) => {
            if (!opened) return
            go('new-chat')
            focusBox()
          })
      } else if (key === '.' && chat) {
        const here = chats.find((one) => one.id === chat)
        if (canStop(here)) {
          e.preventDefault()
          stopChat(chat)
        }
      } else if (key === ',') {
        e.preventDefault()
        if (settingsOpen) closeSettings()
        else openSettings()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  // The desktop menu's items that have no key here (desktopMenu.ts); Pin and Archive are
  // ChatList's. Fast flips what the model picker's switch does.
  useEffect(() =>
    onMenuCommand((command) => {
      if (command === 'focusComposer') focusBox()
      else if (command === 'openPullRequests') go('pull-requests')
      else if (command === 'toggleFastMode') toggleFast()
      else if (command === 'newProject')
        void openFolder().then((opened) => {
          if (!opened) return
          go('new-chat')
          focusBox()
        })
      else if (command === 'switchProject') {
        // The project picker of New chat's box, where a chat's project is chosen; from any
        // other page New chat comes up first. Not while the right panel covers the page.
        if (panel.open && panel.wide) return
        // A picker already open stays open. Timers, not frames: a window in the background
        // draws no frames, and the menu works there too.
        const open = (tries: number) => {
          const chip = shownProjectChip(shell.current)
          if (chip) {
            if (chip.getAttribute('aria-expanded') !== 'true') chip.click()
          } else if (tries > 0) window.setTimeout(() => open(tries - 1), 50)
        }
        if (active === 'new-chat') open(0)
        else {
          go('new-chat')
          // Once New chat is drawn.
          window.setTimeout(() => open(20), 0)
        }
      } else if (command === 'previousChat' || command === 'nextChat') {
        // As Ctrl+Tab: not while the chat is hidden behind the right panel.
        if (panel.open && panel.wide) return
        const next = steppedTab(pages, command === 'nextChat' ? 1 : -1)
        if (next) setPages(next)
      }
    }),
  )

  useEffect(() => {
    const back = (e: StorageEvent) => {
      if (e.key !== SIDE_BACK || !e.newValue) return
      sideChatReturned(e.newValue)
      openTool('chat')
    }
    window.addEventListener('storage', back)
    return () => window.removeEventListener('storage', back)
  })

  // What the window started ends with it: a slide or a timer left running would draw into,
  // and set the state of, a window that is gone.
  useEffect(
    () => () => {
      window.clearTimeout(peekTimer.current)
      window.clearTimeout(searchTimer.current)
      sliding.current?.()
      peeking.current?.()
      panelSliding.current?.()
    },
    [],
  )

  // The app kept crashing with a chat up: it started without it, and says so.
  useEffect(() => {
    const left = leftChatOut()
    if (!left) return
    leaveCrashedChat(left)
    sayNotice(CHAT_LEFT_OUT)
  }, [])
  // Behind Settings, or the right panel at full width, the chat isn't seen: what happens in it is
  // told, and it isn't read.
  const chatCovered = settingsOpen ? 'settings' : panel.open && panel.wide ? 'panel' : null
  useEffect(() => setChatCovered(chatCovered), [chatCovered])
  const showChat = useRef<(id: string) => void>(() => {})
  useEffect(() => {
    // A pressed note: of a page in Settings, of what waits, of a side chat, or of a chat.
    showChat.current = (id) => {
      const waits = id === WAITING_TAG
      if (!waits && openPlace(id)) return
      if (settingsOpen) closeSettings()
      if (waits) return inTab('waiting')
      const side = sideOf(id)
      if (side) {
        bringSideChat(side)
        return openTool('chat')
      }
      go(`chat:${id}`)
      focusShown(shownChatBox)
    }
  })
  useEffect(() => onNotified((id) => showChat.current(id)), [])
  // The server did, with this window up: a chat in front is left as at a start, and unmounted (its
  // box keeps what is in it). Any other page stays as it is.
  useEffect(
    () =>
      shellBridge()?.onCrashedRepeatedly?.(() => {
        leaveChatsAhead()
        const left = chatOf(pageOn(pages))
        if (!left) return
        flushSync(() => {
          setCrashed(left)
          setPages(leaveChat(pages))
          setVisited((was) => was.filter((id) => id !== pages.on))
        })
        leaveCrashedChat(left)
        sayNotice(CHAT_LEFT_OUT)
      }),
    [pages],
  )
  // The desktop shell hears which chats work or need you; its notifications open them too.
  useEffect(() => watchChats((id) => showChat.current(id)), [])

  return (
    <div
      className="nd"
      ref={shell}
      data-rail={railOpen ? 'open' : 'closed'}
      // What the person's own picture may be seen through (styles/features/backdrop.css).
      data-shows={active === 'new-chat' ? 'home' : chat ? 'chat' : undefined}
      data-peek={peek || undefined}
      data-panel={panel.open ? 'open' : 'closed'}
      data-wide={wideShown || undefined}
      data-cramped={cramped || undefined}
      data-chat={panel.open && panel.wide ? 'hidden' : undefined}
      style={{ '--yl-panel-w': `${panel.width}px` } as CSSProperties}
      {...folderDrop.handlers}
    >
      <aside className="nd-rail" aria-label="Sidebar" ref={rail} inert={!railOpen && !peek}>
        <div
          className="nd-rail__inner"
          onPointerEnter={() => {
            if (!peek || pinning.current) return
            enterPeek()
            if (peeking.current || peekAt.current < 1) runPeek(1)
          }}
          onPointerLeave={() => {
            if (peek && !pinning.current) leavePeek()
          }}
        >
          <div className="nd-top">
            <button
              ref={switcher}
              className="nd-workspace"
              aria-label="Profile"
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              onClick={() => setProfileOpen((open) => !open)}
            >
              <span
                className="nd-workspace__avatar"
                style={{ backgroundImage: `url(${faceOf(me)})` }}
                aria-hidden
              />
              <span className="nd-workspace__name">{shownName(me)}</span>
              <svg
                className="nd-workspace__chevron"
                width="10"
                height="10"
                viewBox="0 0 10 10"
                aria-hidden
              >
                <path d="M2.5 4 5 6.5 7.5 4" />
              </svg>
            </button>
            <div className="nd-top__actions">
              <button
                className="nd-top__icon"
                aria-label="Search"
                aria-keyshortcuts={keys.aria('search', MAC ? 'Meta+K' : 'Control+K')}
                onClick={openSearch}
              >
                <ScanSearchIcon />
                <Tip label="Search" keys={keys('search', SEARCH_KEYS)} />
              </button>
              <span className="nd-top__slot" aria-hidden />
            </div>
          </div>
          <ModuleNav
            active={active}
            onSelect={(page) => {
              // The overview of what waits comes up beside the page that's up, not in its place.
              if (page === 'waiting') inTab(page)
              else go(page)
              if (page === 'new-chat') focusBox()
            }}
          />
          <ChatList
            selected={chat}
            onSelect={(id, another) => {
              if (another) inTab(`chat:${id}`)
              else go(`chat:${id}`)
              // Into its box, as from the palette: typing, Escape and Ctrl+F are the chat's.
              focusShown(shownChatBox)
            }}
            onNewChat={(project, another) => {
              void chooseProject(project)
              if (another) inTab('new-chat')
              else go('new-chat')
              focusBox()
            }}
            onGone={(id) => setPages((was) => withoutChats(was, (one) => one === id))}
            onReveal={() => !railUp && setRail(true)}
          />
          {/* How the line to the server is doing, over the page while the sidebar is closed
              (features/sidebar). */}
          <ConnectionLine float={!railOpen && !peek} />
          {/* Once, after the classic interface: what changed (features/upgrade/NewLook.tsx). */}
          <NewLook />
          {/* Once, on a first start: the chats other agents saved here (features/imports). */}
          <ImportOffer />
          {/* The agents: connect them, and news of a limit (AgentsCard.tsx). */}
          <AgentsCard onOpen={(page) => openSettings(page)} />
          {/* TasteCode's: Settings at the sidebar's foot, with the update over it while there's
              news (features/sidebar/SettingsRow.tsx, UpdateRow.tsx). */}
          <SettingsRow
            open={settingsOpen}
            onToggle={() => (settingsOpen ? closeSettings() : openSettings())}
          />
        </div>
      </aside>
      <main className="nd-main" ref={mainCard} inert={panel.open && panel.wide}>
        {sheets.map(({ key, item: tab, gone }) => {
          const on = !gone && tab.id === pages.on
          const kind = kindOf(tab.page)
          // Drawn in first-visit order so reordering top tabs never moves DOM nodes (which
          // destroys an Electron <webview>'s page).
          const id = chatOf(tab.page)
          // Sent from New chat: its box glides from that page to the chat's foot (Composer.tsx), so
          // the chat is there at once and the page it came from goes without its box.
          const sent =
            sentTo !== null &&
            (gone ? liveTabs.get(tab.id)?.page === `chat:${sentTo}` : id === sentTo)
          const turn = (page: string) => setPages((was) => turnTo(was, tab.id, page))
          return (
            <div
              key={key}
              className="nd-body yl-page"
              data-page={kind?.dataPage}
              data-on={on || undefined}
              data-first={key === firstSheet || undefined}
              data-sent={sent || undefined}
              data-panel-open={(tab.panel?.open && !tab.panel.wide && !cramped) || undefined}
              style={
                tab.panel?.open
                  ? ({ '--yl-page-w': `${paneWidth(widths, tab.panel.pane)}px` } as CSSProperties)
                  : undefined
              }
              inert={!on}
            >
              {tab.page === 'new-chat' && <HomeFace />}
              {tab.page === 'new-chat' && (
                <Composer
                  draft={tab.draft}
                  visible={on}
                  autoFocus={on}
                  onSent={(chatId) => {
                    setSentTo(chatId)
                    turn(`chat:${chatId}`)
                  }}
                />
              )}
              {id && (
                <ChatView
                  key={id}
                  id={id}
                  resting={rests(recent, tab.id)}
                  active={on}
                  fading={!on && (gone || lately.some((one) => one.item === tab.id))}
                  onInfo={() => openTool('info')}
                  onChanges={() => openTool('changes')}
                  onNew={() => {
                    turn('new-chat')
                    focusBox()
                  }}
                  onFork={(fork) => inTab(`chat:${fork}`)}
                />
              )}
              {kind?.id === 'browser' && (
                <section className="yl-pane yl-tabpane" data-on="" aria-label="Browser">
                  <Suspense fallback={null}>
                    <BrowserPane
                      active={on && !(panel.open && panel.wide)}
                      // Ctrl+W inside the page.
                      close={() => pages.tabs.length > 1 && closePage(tab.id)}
                      tab={{
                        start: browserStateOf(tab.state),
                        chat: lastChat,
                        onPage: (page) =>
                          setPages((was) => withState(was, tab.id, page.url ? page : undefined)),
                      }}
                    />
                  </Suspense>
                </section>
              )}
              {kind?.id === 'terminal' && (
                <section className="yl-pane yl-tabpane" data-on="" aria-label="Terminal">
                  <Suspense fallback={null}>
                    <TerminalPane active={on && !(panel.open && panel.wide)} chat={null} />
                  </Suspense>
                </section>
              )}
              {tab.page === 'waiting' && (
                <Suspense fallback={null}>
                  <Waiting
                    active={on && !(panel.open && panel.wide)}
                    onOpen={(sent) => inTab(`chat:${sent}`)}
                    onClose={() => closePage(tab.id)}
                  />
                </Suspense>
              )}
              {tab.page === 'profile' && (
                <Suspense fallback={null}>
                  <Profile
                    onSettings={(section) => openSettings(section)}
                    onPullRequests={() => go('pull-requests')}
                  />
                </Suspense>
              )}
              {tab.page === 'pull-requests' && (
                <Suspense fallback={null}>
                  <PullRequests
                    active={on && !(panel.open && panel.wide)}
                    onChat={(sent) => turn(`chat:${sent}`)}
                    onSettings={() => openSettings('github')}
                  />
                </Suspense>
              )}
            </div>
          )
        })}
      </main>
      <Welcome
        onDone={() => {
          go('new-chat')
          focusBox()
        }}
      />
      {settingsMade.current && (
        // Hidden it keeps the section and what was typed, but its watches and keys stop.
        <Activity mode={settingsSheet ? 'visible' : 'hidden'}>
          <Suspense fallback={null}>
            <Settings
              closing={!settingsOpen}
              onClose={closeSettings}
              section={settingsAt.section}
              run={settingsAt.run}
              onSection={keepSettingsSection}
            />
          </Suspense>
        </Activity>
      )}
      {newProject.open && (
        <Suspense fallback={null}>
          <NewProject
            key={newProject.run}
            start={newProject.kind}
            into={newProject.folder}
            onDone={() => {
              go('new-chat')
              focusBox()
            }}
          />
        </Suspense>
      )}
      <PageTabs
        pages={pages}
        corner={mainCard}
        hidden={panel.open && panel.wide}
        onPick={(id) => setPages((was) => (was.on === id ? was : { ...was, on: id }))}
        onClose={closePage}
        onNew={() => newTab()}
        onMove={(id, to) => setPages((was) => moveTab(was, id, to))}
      />
      <ZoomPill />
      {/* What happened in another chat meanwhile (features/notify). */}
      <NotesInWindow low={settingsOpen} onOpen={(id) => showChat.current(id)} />
      {/* TasteCode's: what the window can do now, in the Mac's menu bar. */}
      <MenuBar
        settingsOpen={settingsOpen}
        pages={pages}
        chats={chats}
        railOpen={railUp}
        panel={panel}
        folder={folderPath}
        act={{
          newTab,
          newChatIn: (project) => {
            void chooseProject(project)
            inTab('new-chat')
            focusBox()
          },
          newProject: () => openNewProject(),
          openFolder: () =>
            void openFolder().then((opened) => {
              if (!opened) return
              go('new-chat')
              focusBox()
            }),
          openInEditor: () => folderPath && void openInEditor({ root: folderPath }),
          runScript: (script) => {
            if (folderPath) askRun(folderPath, script)
            openTool('terminal')
          },
          close: () => closeOne(true),
          index: () => chat && openIndex(chat),
          rail: () => setRail(!railUp),
          panel: toggleRightPanel,
          wide: () => setWide(!panel.wide),
          tool: toolKey,
          search: openSearch,
          page: (page) => (page === 'profile' ? openProfile() : inTab(page)),
          chat: (id) => {
            go(`chat:${id}`)
            focusShown(shownChatBox)
          },
          tab: (id) => setPages({ ...pages, on: id }),
          step: (by) => {
            const next = steppedTab(pages, by)
            if (next) setPages(next)
          },
          write: focusBox,
          settings: () => openSettings(),
        }}
      />
      <ImagePeek />
      <ProfileMenu
        open={profileOpen}
        anchor={switcher}
        onClose={(returnFocus) => {
          setProfileOpen(false)
          if (returnFocus) switcher.current?.focus({ preventScroll: true })
        }}
        onSettings={(section) =>
          openSettings(
            section === 'shortcuts' || section === 'accounts' || section === 'agents'
              ? section
              : undefined,
          )
        }
        onProfile={openProfile}
      />
      <RightPanel
        ref={panelColumn}
        owner={pages.on}
        chat={chat}
        held={pages.tabs.map((tab) => ({ owner: tab.id, tabs: tab.panel?.tabs ?? [] }))}
        open={panel.open}
        shown={panelShown}
        tabs={panel.tabs}
        pane={panel.pane}
        onPane={showPane}
        onOpen={openTool}
        onPick={pickTool}
        onClose={closeTool}
        onMove={(tab, to) =>
          setPages((was) => {
            const tabs = was.tabs.find((one) => one.id === was.on)?.panel?.tabs ?? []
            return withPanel(was, was.on, { tabs: moved(tabs, tabs.indexOf(tab), to) })
          })
        }
      />
      {panel.open && !wideShown && (
        <div
          className="yl-grip"
          aria-hidden
          onPointerDown={startResize}
          onDoubleClick={() => {
            glides.current = true
            keepWidth(null)
          }}
        />
      )}
      {panelShown && (
        <button
          className="nd-top__icon yl-wide-toggle"
          data-off={!panel.open || undefined}
          inert={!panel.open}
          aria-label={panel.wide ? 'Show chat' : 'Hide chat'}
          aria-pressed={panel.wide}
          aria-keyshortcuts={keys.aria('wide', MAC ? 'Alt+Meta+E' : 'Control+Alt+E')}
          onClick={() => setWide(!panel.wide)}
        >
          <HideChatIcon />
          <Tip label={panel.wide ? 'Show chat' : 'Hide chat'} keys={keys('wide', WIDE_KEYS)} end />
        </button>
      )}
      <button
        className="nd-top__icon yl-right-toggle"
        aria-label="Right panel"
        aria-pressed={panel.open}
        aria-keyshortcuts={keys.aria('panel', MAC ? 'Alt+Meta+B' : 'Control+Alt+B')}
        onClick={toggleRightPanel}
      >
        <RightPanelIcon />
        <Tip
          label={panel.open ? 'Close panel' : 'Open panel'}
          keys={keys('panel', RIGHT_PANEL_KEYS)}
          end
        />
      </button>
      <WindowControls />
      {peek && (
        <span className="nd-top__icon nd-toggle-ghost" aria-hidden>
          <CloseSidebarIcon />
        </span>
      )}
      <button
        className="nd-top__icon nd-toggle"
        aria-label={railUp ? 'Close sidebar' : peek ? 'Keep sidebar open' : 'Open sidebar'}
        aria-keyshortcuts={keys.aria('sidebar', 'Meta+B Control+B')}
        onClick={() => setRail(!railUp)}
        onPointerEnter={() => {
          if (peek && !pinning.current) enterPeek()
        }}
        onPointerLeave={() => {
          if (peek && !pinning.current) leavePeek()
        }}
      >
        <CloseSidebarIcon />
        <Tip
          label={railUp ? 'Close sidebar' : peek ? 'Keep open' : 'Open sidebar'}
          keys={keys('sidebar', SIDEBAR_KEYS)}
        />
      </button>
      {!railOpen && (
        <div
          className="nd-peekzone"
          aria-hidden
          onPointerEnter={() => {
            if (pinning.current) return
            enterPeek()
            if (peek) runPeek(1)
            else peekTimer.current = window.setTimeout(showPeek, PEEK_DWELL_MS)
          }}
          onPointerLeave={() => {
            if (!pinning.current) leavePeek()
          }}
        />
      )}
      <FolderDropArea over={folderDrop.over} />
      {search && (
        <Palette
          key={searchRun}
          itemsOf={searchItems}
          findMessages={findMessages}
          closing={search === 'closing'}
          onClose={closeSearch}
        />
      )}
      <MessageIndexHost />
      <FeedbackSheet />
      <ContextSheet />
    </div>
  )
}
