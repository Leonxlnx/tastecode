/**
 * The new design, stripped down for Yolren: a sidebar holding only its top
 * bar (account switcher, search, close sidebar), and the dashboard, an empty
 * rounded card set into the sidebar's grey. Styles live in new-design.css.
 * The lab's modules, chat list, New chat page and New project dialog are
 * left out for now.
 *
 * Opening and closing: one toggle button, outside the sidebar so it never
 * leaves the screen. As the sidebar slides shut, the toggle rides with its
 * edge until it reaches its parking spot (by the window buttons on macOS)
 * and waits there while the rest slides away and fades; opening, it rides
 * back out. Its icon flips to point the way the sidebar will move. One
 * frame loop drives the column, the card's left gap and (through CSS) the
 * toggle, snapped to device pixels, so they move as one (desktop.css).
 *
 * With the sidebar closed, resting the pointer on the window's left edge
 * brings it back as a card floating over the dashboard (a peek) until the
 * pointer leaves it. The toggle comes in on the card, fixed to its top bar (a
 * stand-in at its parked spot fades out as the card arrives and back as it
 * leaves), and pins it: the card settles into the sidebar's place as its
 * column opens.
 *
 * ⌘B (Ctrl+B elsewhere) opens and closes the sidebar, as in VS Code. Resting
 * on a top-bar button shows a hint with its name and shortcut (Tip).
 */
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { flushSync } from 'react-dom'
import '../styles/new-design.css'
import { AgentsCard } from '../AgentsCard'
import { ChatView } from '../chat/ChatView'
import {
  folderOf,
  askFind,
  onNotified,
  searchMessages,
  setCurrentChat,
  stopChat,
  useChats,
  useChatsKnown,
} from '../chat/store'
import { Composer } from '../Composer'
import { host } from '../host'
import { onMenuCommand, steppedTab } from '../desktopMenu'
import {
  ChatIcon,
  HideChatIcon,
  NewTabIcon,
  NoFolderIcon,
  RightPanelIcon,
  SettingsIcon,
  StopIcon,
  YouIcon,
} from '../icons'
import { Palette, type PaletteItem } from '../Palette'
import { NO_FOLDER } from '../places'
import {
  allProjects,
  chooseProject,
  openFolder,
  refreshProject,
  switchProject,
  useWorkspace,
} from '../workspace'
import { NewChatIcon } from './NewChatIcon'
import { ChatList } from '../ChatList'
import { ModuleNav } from '../ModuleNav'
import {
  chatOf,
  closeTab,
  moveTab,
  goTo,
  loadPages,
  NEW_TAB_KEYS,
  openTab,
  pageOn,
  PageTabs,
  savePages,
  SHUT,
  turnTo,
  withoutChats,
  withPanel,
} from '../PageTabs'
import { moved } from '../tabs'
import { ZoomPill } from '../ZoomPill'
import { setBrowseShell, showChats } from '../browse'
import { LinkMenu } from '../LinkMenu'
import { ProfileMenu } from '../ProfileMenu'
import { watchChats } from '../signals'
import { UpdateButton } from '../UpdateButton'
import {
  loadPanel,
  paneForKey,
  PANEL_WIDTH,
  panelTools,
  RightPanel,
  savePanel,
  tabForTool,
  toolOfTab,
  type PaneId,
  type PanelState,
  type TabId,
} from '../RightPanel'
import { SIDE_BACK, sideChatReturned } from '../panel/SideChat'
import { Tip } from '../Tip'
import { WindowControls } from '../WindowControls'
import { bezier, reducedMotion, tween } from './motion'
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
import type { SettingsSection } from '../Settings'
import logo from '../assets/logo.png'
import { PRODUCT_NAME } from '../product'

/**
 * The sidebar's curve is mirror-symmetric (x2 = 1 - x1, y2 = 1 - y1), so
 * opening is exactly closing played backwards and both feel the same
 * speed.
 */
const easeDrawer = bezier(0.35, 0, 0.65, 1)
/** A full open or close; shorter slides (reversed mid-way) scale down. */
const DRAWER_MS = 360
/** The right panel: opening, it sets off at once and settles softly; shutting, it gathers
    speed and is gone a little sooner. */
const easePanelIn = bezier(0.22, 1, 0.36, 1)
const easePanelOut = bezier(0.5, 0, 0.75, 0.6)
const PANEL_IN_MS = 480
const PANEL_OUT_MS = 300
/** The chat card going or coming back (setWide): a long way, on the opening's curve. */
const WIDE_MS = 520

/** The peeking card's gap to the window's edges. */
const PEEK_INSET = 8
/** How far past its own width it hides, so its shadow goes with it. */
const PEEK_HIDE = PEEK_INSET + 32
/** In: a glide that lands softly. Out: quicker, gathering speed as it goes. */
const PEEK_IN_MS = 300
const PEEK_OUT_MS = 220
const easePeekIn = bezier(0.25, 1, 0.5, 1)
const easePeekOut = bezier(0.4, 0, 1, 1)
/** A beat on the edge before it peeks, so sweeping past the edge doesn't. */
const PEEK_DWELL_MS = 60
/** A beat after the pointer leaves before it hides, so a slip off it doesn't. */
const PEEK_LINGER_MS = 320

/** Script-set properties of the peek, cleared once it's gone. */
const PEEK_VARS = ['--nd-peek-x', '--nd-peek-k', '--nd-peek-inset', '--nd-peek-p']

/** Script-set properties of a slide, cleared once it has finished. */
const SLIDE_VARS = ['--nd-card-left', '--nd-rail-fade']

/**
 * Rounds a length to the display's own pixels (half a CSS pixel on Retina),
 * so whatever it moves stays sharp yet steps half as coarsely as whole CSS
 * pixels would.
 */
const snap = (px: number) => {
  const dpr = window.devicePixelRatio || 1
  return Math.round(px * dpr) / dpr
}

/**
 * How visible the sidebar's content is at a given openness (0 shut, 1
 * open): gone by the time the toggle parks, fully there for the last fifth,
 * so nothing slides past the parked toggle.
 */
const railFade = (open: number) => {
  const t = Math.min(1, Math.max(0, (open - 0.4) / 0.4))
  return t * t * (3 - 2 * t)
}

// Settings, New project and Pull requests load the first time they're opened.
const Settings = lazy(() => import('../Settings').then((m) => ({ default: m.Settings })))
const NewProject = lazy(() => import('../NewProject').then((m) => ({ default: m.NewProject })))
const PullRequests = lazy(() =>
  import('../PullRequests').then((m) => ({ default: m.PullRequests })),
)

const MAC = navigator.userAgent.includes('Mac')
/** The sidebar's shortcut as the keyboard shows it. */
const SIDEBAR_KEYS = MAC ? '⌘B' : 'Ctrl B'
/** Search's shortcut as the keyboard shows it. */
const SEARCH_KEYS = MAC ? '⌘K' : 'Ctrl K'
/** The right panel's shortcut as the keyboard shows it: ⌘B's partner, with ⌥. */
const RIGHT_PANEL_KEYS = MAC ? '⌥⌘B' : 'Ctrl Alt B'
/** Hiding the chat (the panel filling the window): E for expand, with ⌥ like the panel's. */
const WIDE_KEYS = MAC ? '⌥⌘E' : 'Ctrl Alt E'

export function NewDesign() {
  const [railOpen, setRailOpen] = useState(true)
  // The sidebar is closed but showing as a card (drawn as one from the
  // moment it starts sliding in until it has slid out).
  const [peek, setPeek] = useState(false)
  const shell = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLElement>(null)
  // The tabs over the card, a page on each (PageTabs.tsx): a module's (`new-chat`…), a chat
  // (`chat:<id>`) or `settings`. `active` is the page on the tab that's up.
  const [pages, setPages] = useState(loadPages)
  useEffect(() => savePages(pages), [pages])
  const pagesNow = useRef(pages)
  useLayoutEffect(() => {
    pagesNow.current = pages
  })
  // A chat that's gone (deleted here, or in another window) takes its tabs with it. A plain
  // browser's examples aren't the store's chats, so nothing is closed for it there.
  const chats = useChats()
  const chatsKnown = useChatsKnown()
  if (host.available && chatsKnown) {
    const left = withoutChats(pages, (id) => !chats.some((one) => one.id === id))
    if (left !== pages) setPages(left)
  }
  const active = pageOn(pages)
  // The tabs that have been up since the window opened: their pages stay on the card, out
  // of sight, so a tab is as you left it (what you'd typed, where you'd scrolled to).
  const [visited, setVisited] = useState(() => [pages.on])
  if (!visited.includes(pages.on))
    setVisited([...visited.filter((id) => pages.tabs.some((tab) => tab.id === id)), pages.on])
  // The tab Settings was opened from, to go back to.
  const [before, setBefore] = useState<string | null>(null)
  const mainCard = useRef<HTMLElement>(null)
  // The chat on the card, which the chat store follows (the right panel's Info reads it).
  const chat = chatOf(active)
  useEffect(() => setCurrentChat(chat), [chat])
  // The profile dropdown, hanging from the account switcher.
  const [profileOpen, setProfileOpen] = useState(false)
  const switcher = useRef<HTMLButtonElement>(null)
  const sliding = useRef<(() => void) | null>(null)
  // The peek: how far in it is (0 hidden, 1 shown), its running slide, and
  // whether the pointer is over it (the edge or the card).
  const peekAt = useRef(0)
  const peeking = useRef<(() => void) | null>(null)
  const pinning = useRef(false)
  const hovering = useRef(false)
  const peekTimer = useRef<number | undefined>(undefined)
  // The right panel: open or not, its tool and width (kept), whether it's drawn (open, or
  // still sliding shut), and its running slide.
  // Each card tab has its own (PageTabs.tsx); the width is the same for all.
  const [panelWidth, setPanelWidth] = useState(() => loadPanel().width)
  const panel: PanelState = {
    ...(pages.tabs.find((tab) => tab.id === pages.on)?.panel ?? SHUT),
    width: panelWidth,
  }
  const [panelShown, setPanelShown] = useState(panel.open)
  // The wide layout (the panel over the chat card's room), on from the first frame of
  // hiding the chat until the last of bringing it back.
  const [wideShown, setWideShown] = useState(panel.open && panel.wide)
  const panelSliding = useRef<(() => void) | null>(null)
  const panelColumn = useRef<HTMLElement | null>(null)
  // Another card tab came up: its panel is as that tab left it, at once (no slide).
  const [panelFor, setPanelFor] = useState(pages.on)
  if (panelFor !== pages.on) {
    setPanelFor(pages.on)
    setPanelShown(panel.open)
    setWideShown(panel.open && panel.wide)
  }
  useLayoutEffect(() => {
    panelSliding.current?.()
    panelSliding.current = null
    const root = shell.current
    root?.style.removeProperty('--yl-panel-now')
    root?.style.removeProperty('--yl-main-now')
    const slide = panelColumn.current?.firstElementChild as HTMLElement | null | undefined
    slide?.style.removeProperty('width')
  }, [pages.on])

  const cssPx = (name: string, fallback: number) =>
    parseFloat(getComputedStyle(shell.current!).getPropertyValue(name)) || fallback
  const railWidth = () => cssPx('--nd-rail-w', 240)

  /**
   * Slides the sidebar shut or open. Its column narrows (or widens) while
   * its content, pinned to the right edge, slides out of view and fades,
   * and the card's left gap opens (or closes) in step; the toggle follows
   * the column's edge through CSS. All of it from one frame loop, in device
   * pixels, so text stays crisp and nothing drifts apart. A click mid-slide
   * turns it around from wherever it is. Opening while it peeks pins the
   * card instead (pinPeek).
   */
  const setRail = (open: boolean) => {
    window.clearTimeout(peekTimer.current)
    if (pinning.current) return
    if (open && peek) return pinPeek()
    setRailOpen(open)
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
    if (reducedMotion()) {
      frame(to)
      done()
      return
    }
    const duration = Math.max(140, (DRAWER_MS * Math.abs(to - from)) / full)
    sliding.current = tween(from, to, duration, easeDrawer, frame, done)
  }

  /** One frame of the peek, from 0 (hidden past the window's edge) to 1 (in place), in whole pixels. */
  const peekFrame = (p: number) => {
    peekAt.current = p
    const shift = snap(-(railWidth() + PEEK_HIDE) * (1 - p))
    shell.current?.style.setProperty('--nd-peek-x', `${shift}px`)
    // How far in, for the parked toggle's stand-in to fade by (desktop.css).
    shell.current?.style.setProperty('--nd-peek-p', `${p}`)
  }

  /** Slides the peek to `to` from wherever it is, so it can turn round mid-way. */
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
    // Placed off the edge before it's first drawn as a card.
    peekFrame(peekAt.current)
    setPeek(true)
    runPeek(1)
  }

  const hidePeek = () => {
    window.clearTimeout(peekTimer.current)
    if (pinning.current) return
    runPeek(0, () => {
      flushSync(() => setPeek(false))
      PEEK_VARS.forEach((name) => shell.current?.style.removeProperty(name))
    })
  }

  /** Something opened from the card is still in use: a menu, the dialog, a field being typed in. */
  const peekBusy = () => {
    if (document.querySelector('.nd-dd, .nd-menu, dialog[open]')) return true
    const focused = document.activeElement
    return Boolean(focused && rail.current?.contains(focused) && focused.matches('input, textarea'))
  }

  /** The pointer has left: after a beat, and once nothing from the card is in use, it hides. */
  const lingerThenHide = () => {
    window.clearTimeout(peekTimer.current)
    const check = () => {
      if (hovering.current) return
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

  /**
   * Pins the peeking card: the column opens under it while it settles into
   * the sidebar's place (its inset, corners, edge and shadow going to
   * nothing), so when the card is swapped for the docked sidebar nothing
   * moves.
   */
  const pinPeek = () => {
    const root = shell.current
    if (!root) return
    peeking.current?.()
    peeking.current = null
    pinning.current = true
    setRailOpen(true)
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

  // Escape puts the peek away (menus and the dialog take their own Escape first).
  useEffect(() => {
    if (!peek) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !peekBusy()) hidePeek()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  /** Search (Palette.tsx): the button and ⌘K both land here; pressed again, it closes. */
  const [search, setSearch] = useState<'open' | 'closing' | null>(null)
  const [searchRun, setSearchRun] = useState(0)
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
    setSearchRun((run) => run + 1)
    setSearch('open')
  }

  /** Goes to a page (the sidebar's modules and chats): the tab that's on it comes up, else
      the tab you're on turns to it. */
  const go = (page: string) => {
    // New project is a dialog over the window, not a page (the tab keeps its name).
    if (page === 'new-project') return openNewProject()
    setPages((was) => goTo(was, page))
  }

  /** A page in a tab of its own, brought up (the one already on it, if there is one). */
  const inTab = (page: string, last = false) =>
    setPages((was) =>
      was.tabs.some((tab) => tab.page === page) ? goTo(was, page) : openTab(was, page, last),
    )

  /** Puts the caret in the chat box of the tab that's up, once it's drawn. */
  const focusBox = () =>
    requestAnimationFrame(() =>
      shell.current
        ?.querySelector<HTMLElement>('.yl-page[data-on] .yl-chat__field')
        ?.focus({ preventScroll: true }),
    )

  /** A new tab (the +, ⌘T): New chat, ready to type in. */
  const newTab = () => {
    if (panel.open && panel.wide) setWide(false)
    setPages((was) => openTab(was, 'new-chat'))
    focusBox()
  }

  /** Closes a tab. Settings goes back to the tab it was opened from. */
  const closePage = (id: string) => {
    const tab = pages.tabs.find((one) => one.id === id)
    if (!tab) return
    let next = closeTab(pages, id)
    if (
      tab.page === 'settings' &&
      id === pages.on &&
      before &&
      next.tabs.some((one) => one.id === before)
    )
      next = { ...next, on: before }
    setPages(next)
  }

  /** Settings: ⌘, the profile menu's gear and the agents' card all land here. It opens in
      a tab of its own, after the others; closing it goes back to where you were. */
  const [settingsAt, setSettingsAt] = useState<{ section: SettingsSection; run: number }>({
    section: 'general',
    run: 0,
  })
  const openSettings = (section?: SettingsSection) => {
    if (section) setSettingsAt((was) => ({ section, run: was.run + 1 }))
    if (active === 'settings') return
    // The chat's card may be hidden behind the right panel: it comes back first.
    if (panel.open && panel.wide) setWide(false)
    setBefore(pages.on)
    inTab('settings', true)
  }
  // Asked for from deeper in (the model picker's Connect a provider).
  useEffect(() => onSettingsAsk((section) => openSettings(section)))
  const closeSettings = () => {
    const tab = pages.tabs.find((one) => one.page === 'settings')
    if (tab) closePage(tab.id)
  }

  /** Changes the panel of the card's tab that's up (its width: every tab's). */
  const keepPanel = ({ width, ...change }: Partial<PanelState>) => {
    if (width !== undefined) {
      setPanelWidth(width)
      savePanel({ ...panel, width })
    }
    if (Object.keys(change).length) setPages((was) => withPanel(was, was.on, change))
  }

  /**
   * Slides the right panel open or shut: its column widens from nothing to the card's
   * width (plus its gap) or back, frame by frame in device pixels, the card sliding in
   * whole from beyond the window's edge while the dashboard gives way (what's in it rises
   * in behind it: RightPanel.tsx).
   * Pressed again mid-way, it turns round from wherever it is. `change`: anything else to
   * keep with it (the tab a shortcut opens).
   */
  const setPanelOpen = (open: boolean, change: Partial<PanelState> = {}) => {
    // It always opens beside the chat; shut, the chat comes back as it slides away.
    keepPanel({ ...change, open, wide: false })
    const root = shell.current
    const column = panelColumn.current
    if (!root || !column) return
    panelSliding.current?.()
    root.style.removeProperty('--yl-main-now')
    if (open) setPanelShown(true)
    const slide = column.firstElementChild as HTMLElement | null
    if (slide) slide.style.width = ''
    const full = slide?.getBoundingClientRect().width ?? 0
    const from = column.getBoundingClientRect().width
    const to = open ? full : 0
    const frame = (w: number) => root.style.setProperty('--yl-panel-now', `${snap(w)}px`)
    // Shutting it wide: the card keeps its width and slides away whole, the chat's card
    // widening behind it.
    if (!open && wideShown && slide) {
      slide.style.width = `${full}px`
      frame(from)
      flushSync(() => setWideShown(false))
    }
    const done = () => {
      panelSliding.current = null
      root.style.removeProperty('--yl-panel-now')
      if (slide) slide.style.width = ''
      if (!open) setPanelShown(false)
    }
    frame(from)
    if (reducedMotion() || !full) {
      frame(to)
      done()
      return
    }
    const whole = open ? PANEL_IN_MS : PANEL_OUT_MS
    const duration = Math.max(140, (whole * Math.abs(to - from)) / full)
    panelSliding.current = tween(from, to, duration, open ? easePanelIn : easePanelOut, frame, done)
  }

  /** The right panel: its button and ⌥⌘B both land here. */
  const toggleRightPanel = () => setPanelOpen(!panel.open)

  /**
   * Hides the chat card so the panel fills the window, or brings it back: the middle
   * column narrows to the dashboard's left gap or widens again, frame by frame on the
   * panel's curve, the panel's card growing or giving way with it (in the wide layout it
   * takes the rest of the row). The chat's content fades out at once, and back in as its
   * card settles.
   */
  const setWide = (wide: boolean) => {
    if (!panel.open || wide === panel.wide) return
    keepPanel({ wide })
    const root = shell.current
    const column = panelColumn.current
    const railBox = rail.current?.getBoundingClientRect()
    if (!root || !column || !railBox) return setWideShown(wide)
    panelSliding.current?.()
    root.style.removeProperty('--yl-panel-now')
    const inset = cssPx('--nd-card-inset', 8)
    const room = window.innerWidth - railBox.width
    const from = column.getBoundingClientRect().left - railBox.right
    // Wide, the middle column keeps only the dashboard's left gap; back, its width beside
    // the panel at its own width (panel.css: --yl-panel-fit).
    const fit = Math.max(PANEL_WIDTH.min, Math.min(panel.width, room - 460))
    const to = wide ? (railOpen ? 0 : inset) : room - fit - inset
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
    panelSliding.current = tween(from, to, WIDE_MS, easePanelIn, frame, done)
  }

  /** Puts an open tab up. */
  const showPane = (tab: TabId) => {
    if (tab !== panel.pane) keepPanel({ pane: tab })
  }

  /** Opens a tool (the launcher, the + menu, a shortcut) and puts its tab up, the panel
      opened if it's shut: its tab, or with `another` a new one if it takes several, added
      at the end (RightPanel.tsx: tabForTool). */
  const openTool = (tool: PaneId, another = false) => {
    const pane = tabForTool(panel.tabs, tool, another)
    const tabs = panel.tabs.includes(pane) ? panel.tabs : [...panel.tabs, pane]
    if (panel.open) keepPanel({ tabs, pane })
    else setPanelOpen(true, { tabs, pane })
  }

  /** Closes a tab; the one after it comes up (or before it, at the end). */
  const closeTool = (tab: TabId) => {
    const at = panel.tabs.indexOf(tab)
    const tabs = panel.tabs.filter((one) => one !== tab)
    keepPanel({ tabs, pane: panel.pane === tab ? (tabs[at] ?? tabs[at - 1] ?? null) : panel.pane })
  }

  /** A tool's shortcut: opens it, or shuts the panel when a tab of it is the one up. */
  const toolKey = (tool: PaneId) => {
    if (panel.open && panel.pane && toolOfTab(panel.pane) === tool) setPanelOpen(false)
    else openTool(tool)
  }

  const browserFor = (chat: string | null, show: boolean) => {
    const all = pagesNow.current
    const tab =
      (chat ? all.tabs.find((one) => one.page === `chat:${chat}`) : undefined) ??
      all.tabs.find((one) => one.id === all.on)
    if (!tab) return null
    const state = tab.panel ?? SHUT
    const browser =
      state.tabs.find((one) => toolOfTab(one) === 'browser') ??
      tabForTool(state.tabs, 'browser', false)
    const tabs = state.tabs.includes(browser) ? state.tabs : [...state.tabs, browser]
    if (tab.id !== all.on)
      setPages((was) =>
        withPanel(was, tab.id, show ? { open: true, tabs, pane: browser } : { tabs }),
      )
    else if (show && !(state.open && state.pane === browser)) {
      if (state.open) keepPanel({ tabs, pane: browser })
      else setPanelOpen(true, { tabs, pane: browser })
    } else if (tabs !== state.tabs) keepPanel({ tabs })
    return `${tab.id} ${browser}`
  }
  const browseNow = useRef(browserFor)
  useLayoutEffect(() => {
    browseNow.current = browserFor
  })
  useEffect(() => setBrowseShell({ browserFor: (chat, show) => browseNow.current(chat, show) }), [])
  // The chats open in a tab, each with a Browser of its own their agents may drive.
  useEffect(() => showChats(pages.tabs.flatMap((one) => chatOf(one.page) ?? [])), [pages.tabs])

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
      keepPanel({ width })
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', up)
  }

  /** Search's messages: every chat's messages with the words, as the host finds them.
      Picking one opens its chat with the find bar on the words, at that message. */
  const findMessages = async (query: string): Promise<PaletteItem[]> => {
    const hits = await searchMessages(query)
    return hits.flatMap((hit) => {
      const where = chats.find((one) => one.id === hit.chat)
      if (!where) return []
      return [
        {
          id: `m:${hit.chat}:${hit.item}`,
          group: 'Messages' as const,
          label: hit.text,
          detail: where.title || 'New chat',
          icon: hit.who === 'you' ? <YouIcon /> : <ChatIcon />,
          run: () => {
            go(`chat:${hit.chat}`)
            askFind(hit.chat, query, hit.item)
          },
        },
      ]
    })
  }

  /** What search finds: the chats (latest first), the projects and what the app does. */
  const searchItems = (): PaletteItem[] => {
    const here = chat ? chats.find((one) => one.id === chat) : undefined
    const working = here?.state === 'running' || here?.state === 'waiting'
    const fresh = () => {
      go('new-chat')
      focusBox()
    }
    const actions: (Omit<PaletteItem, 'group'> | false)[] = [
      { id: 'new-chat', label: 'New chat', icon: <NewChatIcon />, run: fresh },
      { id: 'new-tab', label: 'New tab', keys: NEW_TAB_KEYS, icon: <NewTabIcon />, run: newTab },
      (pages.tabs.length > 1 || active !== 'new-chat') && {
        id: 'close-tab',
        label: 'Close tab',
        keys: MAC ? '⌘W' : 'Ctrl W',
        icon: <CloseIcon />,
        run: () => closePage(pages.on),
      },
      working && {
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
        id: 'open-folder',
        label: 'Open folder…',
        icon: <FolderOpenIcon />,
        run: () => void openFolder().then(fresh),
      },
      {
        id: 'settings',
        label: 'Settings',
        keys: MAC ? '⌘,' : 'Ctrl ,',
        icon: <SettingsIcon />,
        run: openSettings,
      },
      {
        id: 'sidebar',
        label: railOpen ? 'Close sidebar' : 'Open sidebar',
        keys: SIDEBAR_KEYS,
        icon: <CloseSidebarIcon />,
        run: () => setRail(!railOpen),
      },
      {
        id: 'panel',
        label: panel.open ? 'Close right panel' : 'Open right panel',
        keys: RIGHT_PANEL_KEYS,
        icon: <RightPanelIcon />,
        run: toggleRightPanel,
      },
      panel.open && {
        id: 'wide',
        label: panel.wide ? 'Show chat' : 'Hide chat',
        keys: WIDE_KEYS,
        icon: <HideChatIcon />,
        run: () => setWide(!panel.wide),
      },
      ...panelTools().map((tool) => ({
        id: `tool:${tool.id}`,
        label: tool.label,
        keys: tool.keys,
        icon: <tool.icon />,
        run: () => openTool(tool.id),
      })),
    ]
    return [
      ...chats
        .toSorted((a, b) => b.updated - a.updated)
        .map((one) => ({
          id: `chat:${one.id}`,
          group: 'Chats' as const,
          label: one.title || 'New chat',
          detail: one.cwd ? folderOf(one.cwd) : 'No folder',
          icon: <ChatIcon />,
          run: () => go(`chat:${one.id}`),
        })),
      ...[NO_FOLDER, ...allProjects(workspace.opened)]
        // (A plain browser's opened folder is named by its name alone, as a placeholder is.)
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

  // ⌘B (Ctrl+B elsewhere) opens and closes the sidebar; while it peeks, it pins it.
  // ⌥⌘B (Ctrl+Alt+B) the right panel, and each of its tools its own (RightPanel.tsx).
  // ⌘K (Ctrl+K) opens search. The tabs: ⌘T a new one, ⌘W closes the one you're in, ⌘1 to
  // ⌘9 go to one by its place, ⌃Tab and ⌃⇧Tab to the next and the one before.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Taken already (the code editor's own keys, ⌘K among them).
      if (e.defaultPrevented) return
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
      // The tabs' own keys go by ⌘ on a Mac, where Ctrl with a letter edits text (and Ctrl+W
      // in a terminal takes a word out), and by Ctrl elsewhere.
      if ((MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const key = e.key.toLowerCase()
        const place = /^Digit[1-9]$/.test(e.code) ? Number(e.code.slice(5)) : 0
        if (key === 't') {
          e.preventDefault()
          newTab()
          return
        }
        if (key === 'w') {
          // In the right panel (or with the chat hidden behind it), it's the panel's tab.
          const inPanel = panelColumn.current?.contains(document.activeElement)
          if (panel.open && panel.pane && (inPanel || chatHidden)) {
            e.preventDefault()
            closeTool(panel.pane)
          } else if (pages.tabs.length > 1 || active !== 'new-chat') {
            e.preventDefault()
            closePage(pages.on)
          }
          // With one tab left, on New chat, the key is the window's own: it closes.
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
      // ⌘/: the keyboard shortcuts, in Settings (by what the key types: on a German
      // keyboard / takes ⇧).
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === '/') {
        e.preventDefault()
        openSettings('shortcuts')
        return
      }
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey) return
      if (e.altKey) {
        // With ⌥ held macOS types a symbol (⌥B is ∫), so this one goes by the key itself.
        if (e.code === 'KeyB') {
          e.preventDefault()
          toggleRightPanel()
        } else if (e.code === 'KeyE' && panel.open) {
          e.preventDefault()
          setWide(!panel.wide)
        }
        return
      }
      const key = e.key.toLowerCase()
      if (key === 'b') {
        e.preventDefault()
        setRail(!railOpen)
      } else if (key === 'k') {
        e.preventDefault()
        openSearch()
      } else if (key === '.' && chat) {
        // ⌘. stops the agent in the chat that's up.
        const here = chats.find((one) => one.id === chat)
        if (here?.state === 'running' || here?.state === 'waiting') {
          e.preventDefault()
          stopChat(chat)
        }
      } else if (key === ',') {
        e.preventDefault()
        if (active === 'settings') closeSettings()
        else openSettings()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  // The desktop menu's items that have no key here (desktopMenu.ts); Pin is ChatList's.
  useEffect(() =>
    onMenuCommand((command) => {
      if (command === 'focusComposer') focusBox()
      else if (command === 'openPullRequests') go('pull-requests')
      else if (command === 'newProject')
        void openFolder().then(() => {
          go('new-chat')
          focusBox()
        })
      else if (command === 'previousChat' || command === 'nextChat') {
        // As Ctrl+Tab: not while the chat is hidden behind the right panel.
        if (panel.open && panel.wide) return
        const next = steppedTab(pages, command === 'nextChat' ? 1 : -1)
        if (next) setPages(next)
      }
    }),
  )

  // The side chat's window handed its chat back (Back to the panel): the side chat comes up
  // here with it (SideChat.tsx).
  useEffect(() => {
    const back = (e: StorageEvent) => {
      if (e.key !== SIDE_BACK || !e.newValue) return
      sideChatReturned(e.newValue)
      openTool('chat')
    }
    window.addEventListener('storage', back)
    return () => window.removeEventListener('storage', back)
  })

  useEffect(() => () => window.clearTimeout(peekTimer.current), [])

  // A chat's notification pressed: that chat comes up.
  useEffect(() => onNotified((id) => setPages((was) => goTo(was, `chat:${id}`))), [])
  // The desktop shell hears which chats work or need you; its notifications open them too.
  useEffect(() => watchChats((id) => setPages((was) => goTo(was, `chat:${id}`))), [])

  return (
    <div
      className="nd"
      ref={shell}
      data-rail={railOpen ? 'open' : 'closed'}
      data-peek={peek || undefined}
      data-panel={panel.open ? 'open' : 'closed'}
      data-wide={wideShown || undefined}
      data-chat={panel.open && panel.wide ? 'hidden' : undefined}
      style={{ '--yl-panel-w': `${panel.width}px` } as CSSProperties}
    >
      <aside className="nd-rail" aria-label="Sidebar" ref={rail} inert={!railOpen && !peek}>
        {/* Fixed at full width and pinned to the right edge, so it slides
            out of view as the column narrows instead of squashing. While it
            peeks, the same element floats as the card. */}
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
          {/* Top bar: the account switcher, then search, then the toggle's
              place (the toggle itself lives outside the sidebar, below). */}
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
                style={{ backgroundImage: `url(${logo})` }}
                aria-hidden
              />
              <span className="nd-workspace__name">{PRODUCT_NAME}</span>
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
              <UpdateButton />
              <button
                className="nd-top__icon"
                aria-label="Search"
                aria-keyshortcuts={MAC ? 'Meta+K' : 'Control+K'}
                onClick={openSearch}
              >
                <ScanSearchIcon />
                <Tip label="Search" keys={SEARCH_KEYS} />
              </button>
              <span className="nd-top__slot" aria-hidden />
            </div>
          </div>
          {/* The modules: select, and reorder by dragging (ModuleNav.tsx). */}
          <ModuleNav active={active} onSelect={go} />
          {/* The chats: Pinned, then organized as you pick (ChatList.tsx). */}
          <ChatList
            selected={chat}
            onSelect={(id, another) => (another ? inTab(`chat:${id}`) : go(`chat:${id}`))}
            onNewChat={(project, another) => {
              void chooseProject(project)
              if (another) inTab('new-chat')
              else go('new-chat')
              focusBox()
            }}
            onGone={(id) => setPages((was) => withoutChats(was, (one) => one === id))}
          />
          {/* The agents: connect them, and news of a limit (AgentsCard.tsx). */}
          <AgentsCard onOpen={openSettings} />
        </div>
      </aside>
      <main className="nd-main" ref={mainCard} inert={panel.open && panel.wide}>
        {/* A page per tab, the one that's up in sight; the others stay as they were left.
            New chat's page: the chat box, in the middle of the card; sending from it starts
            a chat, and its tab turns to it. A chat's page is the chat (chat/ChatView.tsx).
            Settings has a tab of its own (Settings.tsx), there only while it's up: it
            listens for Escape. */}
        {pages.tabs.map((tab) => {
          const on = tab.id === pages.on
          if (!on && (tab.page === 'settings' || !visited.includes(tab.id))) return null
          const id = chatOf(tab.page)
          const turn = (page: string) => setPages((was) => turnTo(was, tab.id, page))
          return (
            <div
              key={tab.id}
              className="nd-body yl-page"
              data-page={
                tab.page === 'settings' || tab.page === 'pull-requests'
                  ? tab.page
                  : id
                    ? 'chat'
                    : undefined
              }
              data-on={on || undefined}
              inert={!on}
            >
              {tab.page === 'new-chat' && <Composer onSent={(sent) => turn(`chat:${sent}`)} />}
              {id && (
                <ChatView
                  key={id}
                  id={id}
                  onInfo={() => openTool('info')}
                  onChanges={() => openTool('changes')}
                  onNew={() => turn('new-chat')}
                  onFork={(fork) => inTab(`chat:${fork}`)}
                />
              )}
              {tab.page === 'settings' && (
                <Suspense fallback={null}>
                  <Settings
                    onClose={closeSettings}
                    section={settingsAt.section}
                    run={settingsAt.run}
                  />
                </Suspense>
              )}
              {tab.page === 'pull-requests' && (
                <Suspense fallback={null}>
                  <PullRequests
                    onChat={(sent) => turn(`chat:${sent}`)}
                    onSettings={() => openSettings('github')}
                  />
                </Suspense>
              )}
            </div>
          )
        })}
      </main>
      {/* New project: a dialog over the window (NewProject.tsx); done, New chat comes up
          on the new project. */}
      {newProject.open && (
        <Suspense fallback={null}>
          <NewProject key={newProject.run} start={newProject.kind} onDone={() => go('new-chat')} />
        </Suspense>
      )}
      {/* The tabs, in the top row over the card (PageTabs.tsx). */}
      <PageTabs
        pages={pages}
        corner={mainCard}
        hidden={panel.open && panel.wide}
        onPick={(id) => setPages((was) => (was.on === id ? was : { ...was, on: id }))}
        onClose={closePage}
        onNew={newTab}
        onMove={(id, to) => setPages((was) => moveTab(was, id, to))}
      />
      <ZoomPill />
      <LinkMenu />
      <ProfileMenu
        open={profileOpen}
        anchor={switcher}
        onClose={(returnFocus) => {
          setProfileOpen(false)
          if (returnFocus) switcher.current?.focus({ preventScroll: true })
        }}
        onSettings={(section) => openSettings(section === 'shortcuts' ? 'shortcuts' : undefined)}
      />
      {/* The right panel: its card, and its tabs in the top row over it (RightPanel.tsx). */}
      <RightPanel
        ref={panelColumn}
        owner={pages.on}
        held={pages.tabs.map((tab) => ({ owner: tab.id, tabs: tab.panel?.tabs ?? [] }))}
        open={panel.open}
        shown={panelShown}
        tabs={panel.tabs}
        pane={panel.pane}
        onPane={showPane}
        onOpen={openTool}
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
            shell.current?.style.removeProperty('--yl-panel-w')
            keepPanel({ width: PANEL_WIDTH.start })
          }}
        />
      )}
      {/* Hiding the chat, beside the panel's toggle while the panel's open. */}
      {panelShown && (
        <button
          className="nd-top__icon yl-wide-toggle"
          data-off={!panel.open || undefined}
          inert={!panel.open}
          aria-label={panel.wide ? 'Show chat' : 'Hide chat'}
          aria-pressed={panel.wide}
          aria-keyshortcuts={MAC ? 'Alt+Meta+E' : 'Control+Alt+E'}
          onClick={() => setWide(!panel.wide)}
        >
          <HideChatIcon />
          <Tip label={panel.wide ? 'Show chat' : 'Hide chat'} keys={WIDE_KEYS} end />
        </button>
      )}
      {/* The right panel's toggle, at the top row's right end. */}
      <button
        className="nd-top__icon yl-right-toggle"
        aria-label="Right panel"
        aria-pressed={panel.open}
        aria-keyshortcuts={MAC ? 'Alt+Meta+B' : 'Control+Alt+B'}
        onClick={toggleRightPanel}
      >
        <RightPanelIcon />
        <Tip label={panel.open ? 'Close panel' : 'Open panel'} keys={RIGHT_PANEL_KEYS} end />
      </button>
      {/* Windows and Linux: the window's minimise, maximise and close, past the toggle. */}
      <WindowControls />
      {/* While it peeks, the toggle is on the card: this stands in for it at
          its parked spot, fading as the card comes and goes. */}
      {peek && (
        <span className="nd-top__icon nd-toggle-ghost" aria-hidden>
          <CloseSidebarIcon />
        </span>
      )}
      {/* The toggle: rides with the sidebar's edge and parks by the window
          buttons once it's shut; while it peeks it's fixed to the card's top
          bar. Over the peeking card it pins it, so the pointer on it counts
          as on the card. */}
      <button
        className="nd-top__icon nd-toggle"
        aria-label={railOpen ? 'Close sidebar' : peek ? 'Keep sidebar open' : 'Open sidebar'}
        aria-keyshortcuts="Meta+B Control+B"
        onClick={() => setRail(!railOpen)}
        onPointerEnter={() => {
          if (peek && !pinning.current) enterPeek()
        }}
        onPointerLeave={() => {
          if (peek && !pinning.current) leavePeek()
        }}
      >
        <CloseSidebarIcon />
        <Tip
          label={railOpen ? 'Close sidebar' : peek ? 'Keep open' : 'Open sidebar'}
          keys={SIDEBAR_KEYS}
        />
      </button>
      {/* With the sidebar closed: the window's left edge, where resting the
          pointer brings it back as a card. */}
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
      {search && (
        <Palette
          key={searchRun}
          items={searchItems()}
          findMessages={findMessages}
          closing={search === 'closing'}
          onClose={closeSearch}
        />
      )}
    </div>
  )
}
