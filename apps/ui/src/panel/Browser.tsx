import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import {
  appZoom,
  Downloads,
  FindBar,
  FullScreenNote,
  nextZoom,
  PageBar,
  useBrowserKeys,
  useBrowserPageNotice,
  useBrowserPageState,
  useZoomChange,
  zoomChanged,
  ZoomLevel,
  type PageAct,
  type PageView,
} from '../features/browser/BrowserTools'
import { titled, visited } from '../features/browser/history'
import { browserShell, type BrowserKey } from '../features/browser/shell'
import { notesToParts, type PageNote } from '../features/browser/notes'
import {
  NotesBar,
  PAGE_ANSWER_MS,
  pagePicture,
  PageNotes,
  withinTime,
  type NotesState,
  type NoteView,
} from '../features/browser/PageNotes'
import { critiqueParts, pageWidth } from '../features/browser/critique'
import { handToBox } from '../features/answers/drafts'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { openOutside, takeAsk, usePanelAsk } from '../features/links/open'
import { webLinkKind } from '../features/links/refs'
import { useChatTakesImages, useCurrentChat } from '../chat/store'
import { host, listPorts } from '../host'
import {
  ArrowIcon,
  BrowserIcon,
  ExternalIcon,
  MoreIcon,
  NewTabIcon,
  PencilIcon,
  RefreshIcon,
  ReviewIcon,
  SearchIcon,
  StopIcon,
} from '../icons'
import { CloseIcon } from '../pages/NavIcons'
import type { BrowserTabState } from '../pageKinds'
import { useLinger } from '../linger'
import { reducedMotion } from '../pages/motion'
import type { PaneProps } from '../RightPanel'
import { askTab, canAskTab } from '../tabAsk'
import { AgentBar } from './AgentBar'
import {
  AGENT_BLANK,
  SESSION_PARTITION,
  useAgentBrowser,
  useBrowserHolds,
  type BrowserSessionKind,
} from './AgentBrowser'
import { Empty, Tool } from './parts'

const MAC = window.yolren
  ? window.yolren.platform === 'darwin'
  : navigator.userAgent.includes('Mac')
const PORTS_MS = 3000
const DONE_MS = 420

/** The part of Electron's <webview> used here. */
type Webview = PageView &
  NoteView & {
    loadURL(url: string): Promise<void>
    goBack(): void
    goForward(): void
    reload(): void
    reloadIgnoringCache(): void
    stop(): void
    canGoBack(): boolean
    canGoForward(): boolean
  }

type NavEvent = Event & { url: string; isMainFrame?: boolean }
type FailEvent = Event & {
  errorCode: number
  errorDescription: string
  validatedURL: string
  isMainFrame: boolean
}
type GoneEvent = Event & { details?: { reason?: string } }

/**
 * What happened to the page's process, shown over it with Reload: it crashed (or was ended), or
 * it stopped answering (a busy loop; Chromium notices once the user clicks or types in it, and it
 * may answer again by itself).
 */
type Trouble = 'crashed' | 'unresponsive'
const TROUBLE: Record<Trouble, { title: string; detail: string }> = {
  crashed: { title: 'This page crashed', detail: 'Reload to open it again.' },
  unresponsive: {
    title: 'This page isn’t responding',
    detail: 'It may recover by itself, or reload it.',
  },
}

/** A server on this computer, or a bare IP address: http, never a search. */
const LOCAL =
  /^(?:(?:[\w-]+\.)*localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:.]+\])(?::\d+)?(?:[/?#].*)?$/i

export function toUrl(text: string) {
  // 0.0.0.0 is where a dev server says it listens; it answers at 127.0.0.1.
  const typed = text
    .trim()
    .replace(/^(?<scheme>http:\/\/|)0\.0\.0\.0(?=[:/?#]|$)/i, '$<scheme>127.0.0.1')
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(typed) || typed.startsWith('about:')) return typed
  if (/^\d{2,5}$/.test(typed)) return `http://localhost:${typed}`
  if (/^:\d{2,5}/.test(typed)) return `http://localhost${typed}`
  if (LOCAL.test(typed)) return `http://${typed}`
  if (/^[^\s/]+\.[a-z]{2,}([/:?#]\S*)?$/i.test(typed)) return `https://${typed}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(typed)}`
}

/**
 * A load the session cancelled before it started. Through the <webview> its rejection arrives as
 * a plain message ("... ERR_FAILED (-2) loading '<url>'", seen in a packaged copy), without the
 * errno and code a webContents' own loadURL error carries; both forms are read.
 */
const isBlocked = (error: unknown) => {
  const { errno, code, message } = (error ?? {}) as {
    errno?: unknown
    code?: unknown
    message?: unknown
  }
  return (
    errno === -20 ||
    errno === -2 ||
    code === 'ERR_BLOCKED_BY_CLIENT' ||
    code === 'ERR_FAILED' ||
    (typeof message === 'string' &&
      /\bERR_(?:BLOCKED_BY_CLIENT \(-20\)|FAILED \(-2\)) loading\b/.test(message))
  )
}
const shown = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '')

/**
 * What the Browser says over a page that failed to load, from Chromium's error code
 * (net_error_list.h): a plain sentence for the failures a person meets, the engine's own words
 * for the rest. A site's own error page (a 404 or 500) is no failure: it loads and shows.
 */
export function loadFailure(
  code: number,
  reason: string,
  url: string,
): { title: string; detail: string } {
  const where = shown(url)
  // -200 to -299: the site's certificate.
  if (code <= -200 && code > -300)
    return {
      title: 'This site’s certificate isn’t trusted',
      detail: `${where} · the connection isn’t private, so the page wasn’t opened`,
    }
  // Blocked by the Browser's own rules (only https, and http on this computer) or not a web address.
  if (code === -20 || code === -10 || code === -300 || code === -301)
    return {
      title: 'This address can’t open here',
      detail: `${where} · the Browser opens https pages, and http pages on this computer`,
    }
  if (code === -106) return { title: 'No internet connection', detail: where }
  if (code === -105 || code === -137)
    return { title: 'Can’t find this site', detail: `${where} · check the address` }
  if (code === -102)
    return { title: 'Can’t reach this page', detail: `Nothing answered at ${where}` }
  return {
    title: 'Can’t reach this page',
    detail: `${where} · ${reason.replace(/^ERR_/, '').replace(/_/g, ' ').toLowerCase()}`,
  }
}

/** How long a load that failed as a refused one does may wait for the shell to say it is a file. */
const FILE_SAID_MS = 1_000
/** Whether two addresses are the same one, however they were written. */
const sameUrl = (one: string, other: string) => {
  try {
    return new URL(one).href === new URL(other).href
  } catch {
    return one === other
  }
}

/** What the address field says of a page in the agent's session, before its address. */
const AGENT_WORD = 'Agent'
const AGENT_TIP = 'This page runs in the agent’s own browser session, without your sign-ins.'

/**
 * A web page's address as the field shows it at rest, in two parts: the host, which is never cut
 * (as in a pop-up window's title, apps/desktop browser-popups.ts popupTitle: when even the host
 * doesn't fit, its start goes and the site's own name at its end stays), and the rest (path,
 * query, fragment), which is cut at its end. Null for an address that isn't http or https.
 */
export function addressParts(url: string): { host: string; rest: string } | null {
  const host = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1]
  if (!host) return null
  return { host, rest: shown(url).slice(host.length) }
}

/**
 * What the address field shows for a page in this session: nothing for the empty page an agent's
 * new view starts on (the agent's address follows from the shell), so the field never flashes
 * "about:blank" while it starts. The user's own about:blank shows as he typed it.
 */
const shownIn = (url: string, session: BrowserSessionKind) =>
  session === 'agent' && url === AGENT_BLANK ? '' : shown(url)

/**
 * Whether what the address field holds is the page's own address, in any spelling of it: the
 * host in any case, with or without a slash at the end of the path, and without a scheme when the
 * person left it out. Anything that can't be read as an address is another address.
 */
function sameAddress(text: string, current: string): boolean {
  try {
    const typed = new URL(toUrl(text))
    const page = new URL(current)
    const scheme = /^[a-z][a-z\d+.-]*:/i.test(text.trim())
    const key = (url: URL) =>
      `${scheme ? url.protocol : ''}//${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`
    return key(typed) === key(page)
  } catch {
    return false
  }
}

/**
 * A Browser in a top tab rather than the right panel (pages/NewDesign.tsx): it starts on the
 * page the tab had, says where it is for the tab's title, icon and saved address, and is never
 * the Browser an agent's commands or a chat's links go to (those stay the panel's).
 */
export type BrowserTab = {
  start: BrowserTabState
  onPage: (page: BrowserTabState) => void
  /** The chat this tab's notes go to: the chat last in front in a card tab; none, New chat's. */
  chat?: string | null
}

/**
 * What can be done with an address the Browser doesn't open: the system's browser (or mail app)
 * takes it when it is one of theirs. Nothing for any other.
 */
function outside(url: string, then?: () => void): PageAct | undefined {
  if (webLinkKind(url) !== 'outside') return undefined
  return {
    label: /^mailto:/i.test(url) ? 'Open in your mail app' : 'Open in your browser',
    onClick: () => {
      openOutside(url)
      then?.()
    },
  }
}
/** How long the Browser says that a link on the page can't open here. */
const REFUSED_MS = 10_000
/** How long a page left without saving may be pressed again (LEAVE_MS in apps/desktop). */
const LEFT_MS = 10_000

/** What the Browser says of the page on screen: its address, and its own title and icon. */
type Shown = { url: string; title: string | undefined; icon: string | undefined }
const NOTHING_SHOWN: Shown = { url: '', title: undefined, icon: undefined }

const notesCount = (count: number) => (count === 1 ? '1 note' : `${count} notes`)
/** How long the Browser says where its notes went. */
const SAID_MS = 3_000
/** What Critique says for a chat whose agent can't see a picture. */
const CRITIQUE_NO_PICTURES = 'Critique needs an agent that takes pictures'
const NO_PICTURES = 'Needs an agent that takes pictures'

const MOST_ICON = 4096

/**
 * The window is going away (the app quits): its pages go with it, and Electron still tells the
 * window each <webview>'s 'destroyed' after 'pagehide' (seen in a packaged copy, 10 ms later). That
 * is no page closing itself: the tab keeps the address it saved. Read as one, it put an ended
 * Browser tab back on its start page at the next start (w12-lockout, A run 1).
 */
let leaving = false
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    leaving = true
  })
  window.addEventListener('pageshow', () => {
    leaving = false
  })
}

/**
 * How long a page that flooded its console must run, loaded again, without the shell saying it
 * floods before its tab forgets the flood. A document the shell said floods keeps it for as long
 * as it is on screen: the shell may say so only once, and ends one that cannot be slowed.
 */
export const FLOOD_FORGET_MS = 10_000

export function BrowserPane({ active, close, place, tab }: PaneProps & { tab?: BrowserTab }) {
  const real = host.available
  const start = tab?.start.url
    ? { url: tab.start.url, session: real ? (tab.start.session ?? 'user') : ('user' as const) }
    : null
  // The address of a page that flooded its console (the shell slowed it down or ended it), kept
  // on the tab as it happens. A tab that comes back on such a page waits for the user: it shows
  // the address over the start page and loads it on Enter or Reload. Loaded by itself, the page
  // froze the window for 9-15 s at every start while its tab stayed open (w12-lockout). Every
  // other page loads as before.
  const [flooded, setFlooded] = useState(() => tab?.start.flooded)
  // The shell said the document on screen floods: it is not forgotten while it is up.
  const [floodedHere, setFloodedHere] = useState(false)
  const [waiting, setWaiting] = useState(() => !!start && tab?.start.flooded === start.url)
  // The page first asked for (it mounts the view; later ones load into it), the session its
  // view runs in (the user's, or the agent's: apps/desktop embedded-browser.ts) and which view it
  // is (a new one whenever the session changes: a page can't change sessions), and where it is.
  const [page, setPage] = useState<{
    url: string
    session: BrowserSessionKind
    mount: number
  } | null>(() => (start && !waiting ? { ...start, mount: 1 } : null))
  const mounts = useRef(start && !waiting ? 1 : 0)
  // Counts the loads asked of the view, so that a late answer to an earlier one changes nothing.
  const loads = useRef(0)
  // The view on screen was refused as it attached (see onGone): it can load nothing more.
  const refused = useRef(false)
  const first = page?.url ?? null
  const session = page?.session ?? 'user'
  // The page on screen runs in the agent's session: the field says so in every state, and stops
  // saying it as soon as the page is closed or replaced by one in the user's session.
  const agentPage = !!page && page.session === 'agent'
  const tipId = useId()
  const [url, setUrl] = useState(() => (waiting ? '' : (start?.url ?? '')))
  const [address, setAddress] = useState(() => (start ? shownIn(start.url, start.session) : ''))
  // The page's own title and icon, for a tab's title and icon.
  const [title, setTitle] = useState<string | undefined>(() => tab?.start.title)
  const [icon, setIcon] = useState<string | undefined>(undefined)
  const [editing, setEditing] = useState(false)
  // At rest, the page's own address is drawn over the field in two parts, so that a long one is
  // cut in its path and never in its host; focused, the field shows the whole address itself.
  const rest = !editing && url && address === shown(url) ? addressParts(url) : null
  // Whether the address field holds words the user typed: false again whenever the app puts an
  // address there itself (focus, a load, the page's navigation, Escape, leaving the field).
  const typed = useRef(false)
  const showAddress = (text: string) => {
    typed.current = false
    setAddress(text)
  }
  /** The address the page itself went to: not over the words the user is typing right now. */
  const showPageAddress = (text: string) => {
    if (!typed.current || document.activeElement !== field.current) showAddress(text)
  }
  const [loading, setLoading] = useState(false)
  const [line, setLine] = useState<'run' | 'done' | null>(null)
  const [runs, setRuns] = useState(0)
  const progress = useRef<HTMLSpanElement>(null)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [failed, setFailed] = useState<{ url: string; reason: string; code: number } | null>(null)
  const [trouble, setTrouble] = useState<Trouble | null>(null)
  // The address of a link on the page that can't open here: said under the address, the page
  // stays up. (An address asked for in the Browser itself is said over the page: `failed`.)
  const [refusedLink, setRefusedLink] = useState<string | null>(null)
  // What the user last asked of the page, until it brings a document: an address (`url`), and
  // what the page on screen was, to put back when the address brings none.
  const asking = useRef<{ url: string; was: Shown } | null>(
    start && !waiting ? { url: start.url, was: NOTHING_SHOWN } : null,
  )
  // How to do again what the user last asked of the page (an address, Back, Reload), until the
  // page goes: one with unsaved changes is kept up, and is asked about first.
  const repeat = useRef<(() => void) | null>(null)
  const [unsaved, setUnsaved] = useState<{ again: (() => void) | null; left?: true } | null>(null)
  // A restart ends a page that doesn't answer before it loads it again: that end is no crash.
  const restarting = useRef(false)
  const [ports, setPorts] = useState<{ port: number; command: string }[] | null>(null)
  const view = useRef<Webview | null>(null)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const ready = useRef(false)
  const field = useRef<HTMLInputElement>(null)
  // The page's webContents (for the keys pressed in it), find and the page's zoom.
  const [guest, setGuest] = useState<number | null>(null)
  const [find, setFind] = useState({ open: false, ask: 0 })
  const [zoom, setZoom] = useState(1)
  // Notes on the page (features/browser/PageNotes.tsx): whether the mode is on, the round as it
  // stands, and the chat box they go to: the panel's goes to the chat on screen (New chat's on
  // New chat), a tab's to the chat its tab names.
  const shownChat = useCurrentChat()
  const boxChat = tab ? (tab.chat ?? null) : shownChat
  const images = useChatTakesImages(boxChat)
  const [notesOn, setNotesOn] = useState(false)
  const [round, setRound] = useState<NotesState>({ notes: [], status: 'empty' })
  const [said, setSaid] = useState<string | null>(null)
  // The newest of these for a page event heard in an effect (another address ends the round).
  const here = useRef(url)
  const notesNow = useRef<{ on: boolean; notes: PageNote[]; chat: string | null }>({
    on: false,
    notes: [],
    chat: null,
  })
  useLayoutEffect(() => {
    const notes = round.writing ? [...round.notes, round.writing] : round.notes
    // Keep the owning chat latched while a panel Browser is inactive (e.g. another chat's tab
    // came up before this chat's tab was closed).
    const chat = notesNow.current.on && !tab && !active ? notesNow.current.chat : boxChat
    notesNow.current = { on: notesOn, notes, chat }
    here.current = url
  })
  /** Flushes any active notes round into its chat box, at most once. */
  const flushNotes = (): number => {
    const { on, notes, chat } = notesNow.current
    if (!on) return 0
    notesNow.current = { on: false, notes: [], chat }
    if (notes.length === 0) return 0
    handToBox(chat, notesToParts(notes))
    return notes.length
  }
  /** Ends the mode; its notes go into the chat box, where the user sends them. */
  const endNotes = () => {
    if (!notesNow.current.on) return
    const count = flushNotes()
    setNotesOn(false)
    setRound({ notes: [], status: 'empty' })
    if (count > 0) setSaid(`${notesCount(count)} added to the chat box`)
  }
  // Closing the Browser tab (panel tab, top Browser tab, or the chat's window tab) unmounts
  // this pane; flush any pending notes once to their owning chat instead of dropping them.
  useEffect(() => () => void flushNotes(), [])
  useEffect(() => {
    if (!said) return
    const timer = window.setTimeout(() => setSaid(null), SAID_MS)
    return () => clearTimeout(timer)
  }, [said])
  // An agent's commands are run by the panel's Browser only, never a tab's.
  const agent = useAgentBrowser({
    active: active && !tab,
    place: tab ? null : place,
    view,
    ready,
    hasPage: !!first,
    session,
    mount: page?.mount ?? 0,
    open: (to, by) => go(to, by),
  })
  // An address being typed makes an empty Browser the user's.
  useBrowserHolds(place, first ? session : editing ? 'user' : 'nothing')
  // A link clicked in a chat (features/links), taken by the Browser that's up; one with the
  // agent's page leaves it to the Browser the panel brings up for it.
  const asked = usePanelAsk('browser')
  useEffect(() => {
    if (active && !tab && !agentPage && asked && takeAsk(asked.id)) go(asked.url)
  }, [active, asked, tab, agentPage])

  // Where a tab's page is, told to the tab when it changes (the latest teller is called).
  const tell = useRef(tab?.onPage)
  useEffect(() => {
    tell.current = tab?.onPage
  })
  useEffect(() => {
    // A waiting page keeps the tab's saved address, title, session and flood as they are.
    if (!tell.current || waiting) return
    if (!first || !/^https?:\/\//i.test(url)) return tell.current({})
    tell.current({
      url,
      session,
      ...(title ? { title } : {}),
      ...(icon && icon.length <= MOST_ICON ? { icon } : {}),
      ...(flooded === url ? { flooded } : {}),
    })
  }, [waiting, first, url, session, title, icon, flooded])

  // Another address forgets the flood; so does the page loaded again once it has run
  // FLOOD_FORGET_MS without flooding. A page the shell ended keeps it.
  useEffect(() => {
    if (!flooded || waiting || !first || !url) return
    if (url !== flooded) return setFlooded(undefined)
    if (floodedHere || trouble === 'crashed') return
    const timer = setTimeout(() => setFlooded(undefined), FLOOD_FORGET_MS)
    return () => clearTimeout(timer)
  }, [flooded, floodedHere, waiting, first, url, trouble])

  // `by`: whose page it is. The user's own (address field, start page, a chat link) always
  // loads in the user's session, an agent's in the agent's; the user's address replaces an
  // agent's view with a new one in the right session, an agent's never replaces the user's page.
  const go = (target: string, by: BrowserSessionKind = 'user') => {
    if (by === 'agent' && first && session === 'user') return
    const asked = ++loads.current
    asking.current = { url: target, was: asking.current?.was ?? { url, title, icon } }
    repeat.current = () => go(target, by)
    endNotes()
    setWaiting(false)
    setRefusedLink(null)
    setUnsaved(null)
    if (loading) setRuns((n) => n + 1)
    setFailed(null)
    if (target !== url) {
      setTitle(undefined)
      setIcon(undefined)
    }
    // A crashed page's view loads the next address in a new process; one that doesn't answer
    // keeps saying so until a page answers in it.
    setTrouble((was) => (was === 'crashed' ? null : was))
    setUrl(target)
    if (by === 'agent') showPageAddress(shownIn(target, by))
    else showAddress(shownIn(target, by))
    // A view main refused at attach is gone: the next address needs a new one. So does one whose
    // first page never came (still loading, stopped, or a file): it takes no address yet, and it
    // has no page that could be lost.
    if (!first || refused.current || (real && (!ready.current || session !== by))) {
      refused.current = false
      ready.current = false
      setGuest(null)
      setLoading(false)
      setNav({ back: false, forward: false })
      setFind((was) => ({ ...was, open: false }))
      mounts.current += 1
      setPage({ url: target, session: real ? by : 'user', mount: mounts.current })
    } else if (real && view.current) {
      void view.current.loadURL(target).catch((error: unknown) => {
        // The Browser's own rules (https, and http only on this computer) cancel such a load
        // before it starts: no did-fail-load comes, the view shows an empty error page. Only its
        // rejection says so; without this the pane stayed blank without a word.
        if (!isBlocked(error)) return
        const refuse = () => {
          if (asked === loads.current)
            setFailed({ url: target, reason: 'ERR_BLOCKED_BY_CLIENT', code: -20 })
        }
        // An address the Browser does open failed so because it is a file, or leads elsewhere:
        // the shell says which (useBrowserPageNotice), at the same moment.
        if (webLinkKind(target) === 'page') window.setTimeout(refuse, FILE_SAID_MS)
        else refuse()
      })
    } else if (frame.current) frame.current.src = target
  }

  // The keys go on in the page after the address field or the find bar: it gets the focus back,
  // or as soon as it is ready when it is a new one (`onReady`), unless the user went elsewhere.
  const wantsFocus = useRef(false)
  const focusPage = () => {
    wantsFocus.current = !ready.current
    if (ready.current) view.current?.focus()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!address.trim()) {
      // Enter on an emptied field loads nothing and puts the page's address back, as Escape does;
      // on the start page there is no address to put back and the field stays as it is.
      if (url) {
        showAddress(shownIn(url, session))
        field.current?.blur()
      }
      return
    }
    // Enter on a waiting tab's own address loads it in the session it was saved in.
    if (waiting && start && !typed.current) {
      field.current?.blur()
      go(start.url, start.session)
      focusPage()
      return
    }
    const target = toUrl(address)
    // Enter on the page's own address (not typed over, or typed in any spelling of it) loads it again in
    // the page's session: an agent's address never loads with the user's sign-ins just because
    // he pressed Enter on it. Only an address he typed goes to his session.
    const again = !!url && (!typed.current || sameAddress(address, url))
    // Leaving the field puts the page's address back, the one this render knows: it goes first,
    // so the address just opened is what the field keeps, also while a new view hasn't navigated
    // (or never does, when its load fails).
    field.current?.blur()
    if (again) go(url, session)
    else go(target)
    focusPage()
  }

  /** What was asked for brought no document: the page on screen is the one from before. */
  const putBack = ({ url, title, icon }: Shown) => {
    loads.current += 1
    setUrl(url)
    showPageAddress(shownIn(url, session))
    setTitle(title)
    setIcon(icon)
    setFailed(null)
  }

  const closePage = () => {
    asking.current = null
    repeat.current = null
    endNotes()
    setRefusedLink(null)
    setUnsaved(null)
    setPage(null)
    setTitle(undefined)
    setIcon(undefined)
    setUrl('')
    showPageAddress('')
    setLoading(false)
    setFailed(null)
    setTrouble(null)
    restarting.current = false
    setNav({ back: false, forward: false })
    setGuest(null)
    setFind({ open: false, ask: 0 })
    setZoom(1)
    ready.current = false
    refused.current = false
  }

  /** Asks the page on screen to go: again once the user leaves it without saving. */
  const move = (way: () => void) => {
    repeat.current = way
    way()
  }
  const goBack = () => move(() => view.current?.goBack())
  const goForward = () => move(() => view.current?.goForward())
  const leave = async () => {
    const again = unsaved?.again
    setUnsaved(again ? null : { again: null, left: true })
    if (guest !== null) await browserShell().leaveBrowserPage?.(guest)
    again?.()
  }

  const openFind = () => setFind((was) => ({ open: true, ask: was.ask + 1 }))
  const zoomPage = (key: 'zoomIn' | 'zoomOut' | 'zoomReset') => {
    const el = view.current
    if (!el || !ready.current) return
    // Levels are the page's own over the app window's zoom, which the page starts at.
    const base = appZoom()
    const level = nextZoom(el.getZoomFactor() / base, key)
    el.setZoomFactor(level * base)
    setZoom(level)
    // Another open page of the same site is zoomed with it, and shows so.
    zoomChanged()
  }
  const readZoom = () => {
    if (view.current && ready.current) setZoom(view.current.getZoomFactor() / appZoom())
  }
  useZoomChange(readZoom)
  // Another window may have changed it meanwhile.
  useEffect(() => {
    if (active) readZoom()
  }, [active])
  const onKey = (key: BrowserKey) => {
    const el = view.current
    if (key === 'address') {
      field.current?.focus()
      field.current?.select()
    } else if (key === 'close') close?.()
    else if (key === 'find') openFind()
    else if (key === 'zoomIn' || key === 'zoomOut' || key === 'zoomReset') zoomPage(key)
    else if (!el) return
    else if (key === 'back') goBack()
    else if (key === 'forward') goForward()
    else if (key === 'reload') reload()
    else if (key === 'hardReload') move(() => view.current?.reloadIgnoringCache())
  }
  useBrowserKeys(guest, onKey)
  useBrowserPageState(guest, (state) => {
    if (state === 'flooded') {
      if (/^https?:\/\//i.test(url)) {
        setFlooded(url)
        setFloodedHere(true)
      }
      return
    }
    setTrouble((was) =>
      state === 'unresponsive' ? (was ?? 'unresponsive') : was === 'unresponsive' ? null : was,
    )
  })

  // What the shell did with the page: it stopped it from going to an address the Browser
  // doesn't open, the address asked for is a file, or it kept a page with unsaved changes up.
  useBrowserPageNotice(guest, (notice, to) => {
    const asked = asking.current
    if (notice === 'unsaved') {
      const again = repeat.current ?? (to ? () => go(to, session) : null)
      asking.current = null
      repeat.current = null
      if (asked) putBack(asked.was)
      setRefusedLink(null)
      setUnsaved({ again })
      return
    }
    if (notice === 'download') {
      // A file the page itself offers changes nothing here; the list of downloads shows it.
      if (!asked || !sameUrl(asked.url, to)) return
      asking.current = null
      // The view that was to show it never had a page: back to the start page.
      if (ready.current) putBack(asked.was)
      else closePage()
      return
    }
    if (!asked) return setRefusedLink(to)
    // The address asked for led there: said over the page, as an address that is refused itself.
    asking.current = null
    loads.current += 1
    setFailed({ url: to || url, reason: 'ERR_BLOCKED_BY_CLIENT', code: -20 })
  })
  useEffect(() => {
    if (refusedLink === null) return
    const timer = window.setTimeout(() => setRefusedLink(null), REFUSED_MS)
    return () => clearTimeout(timer)
  }, [refusedLink])
  useEffect(() => {
    if (!unsaved?.left) return
    const timer = window.setTimeout(() => setUnsaved(null), LEFT_MS)
    return () => clearTimeout(timer)
  }, [unsaved])

  // Loads the page again in a new process: the shell ends one that doesn't answer first (a plain
  // reload would wait for it). Outside the desktop shell a reload is all there is.
  const restart = () => {
    const id = guest
    const shell = browserShell()
    setTrouble(null)
    setFailed(null)
    if (id !== null && shell.restartBrowserPage) {
      restarting.current = true
      void shell.restartBrowserPage(id).catch(() => {
        restarting.current = false
      })
    } else view.current?.reload()
  }

  useEffect(() => {
    const el = view.current
    if (!real || !first || !el) return
    const sync = () => setNav({ back: el.canGoBack(), forward: el.canGoForward() })
    // This view was ready once (a page closing itself first says 'close', which resets `ready`).
    let wasReady = false
    const mounted = page?.mount
    const onReady = () => {
      if (mounted !== undefined) setPainted(mounted)
      wasReady = true
      ready.current = true
      setGuest(el.getWebContentsId())
      setZoom(el.getZoomFactor() / appZoom())
      sync()
      const at = document.activeElement
      if (
        wantsFocus.current &&
        (at === document.body || at?.closest('form') === field.current?.form)
      )
        el.focus()
      wantsFocus.current = false
    }
    // The page is known by its webContents as soon as it is attached: a page that floods its
    // console from its first script may say so (useBrowserPageState) before its DOM is ready.
    // Electron says 'did-attach' a task before the view can answer with that id.
    let naming = 0
    const onAttach = () => {
      try {
        setGuest(el.getWebContentsId())
      } catch {
        naming = window.setTimeout(() => {
          try {
            setGuest(el.getWebContentsId())
          } catch {}
        }, 0)
      }
    }
    const onStart = () => {
      setLoading(true)
      setFailed(null)
    }
    const onStop = () => {
      setLoading(false)
      sync()
    }
    /** Where it went last: a title is of that page, and the address on screen may be a step behind. */
    let went = ''
    // The page lets go of what it showed: nothing asked of it waits for the user any more.
    const onGoing = (e: Event) => {
      if ((e as NavEvent).isMainFrame) repeat.current = null
    }
    const onNavigate = (e: Event) => {
      const { url: to, isMainFrame } = e as NavEvent
      if (isMainFrame === false) return
      // Another document: its own icon comes with it (the title too, or the address stands).
      // A document came in: the page's process is up and answering.
      if (e.type === 'did-navigate') {
        // Its paper comes with it: a long page paints words long before its DOM is ready.
        if (mounted !== undefined) setPainted(mounted)
        asking.current = null
        repeat.current = null
        setRefusedLink(null)
        setUnsaved(null)
        // Notes were about the page that went. The same page loaded again keeps them, and the
        // one being written: a dev server reloads it under an agent's edits.
        if (!sameUrl(to, here.current)) endNotes()
        setTitle(undefined)
        setIcon(undefined)
        restarting.current = false
        setTrouble(null)
        // A new document has not flooded (yet).
        setFloodedHere(false)
      } else if (asking.current && sameUrl(asking.current.url, to)) asking.current = null
      setUrl(to)
      // An agent's session is its own, and so is where it went.
      went = to
      if (session !== 'agent') visited(to)
      showPageAddress(shownIn(to, session))
      sync()
      // Zoom is kept per site, so another site can bring another level.
      if (ready.current) setZoom(el.getZoomFactor() / appZoom())
    }
    const onFail = (e: Event) => {
      const fail = e as FailEvent
      if (!fail.isMainFrame || fail.errorCode === -3) return
      asking.current = null
      endNotes()
      restarting.current = false
      setTrouble(null)
      setFailed({ url: fail.validatedURL, reason: fail.errorDescription, code: fail.errorCode })
    }
    // The page's process is gone (a crash, out of memory, ended): the view keeps its last
    // picture and nothing in it answers. Not when a restart ended it on purpose.
    const onCrash = (e: Event) => {
      const reason = (e as GoneEvent).details?.reason
      if (reason === 'clean-exit' || restarting.current) return
      endNotes()
      setLoading(false)
      setTrouble('crashed')
    }
    // The page closed itself (window.close()): Electron destroys it but keeps its <webview>
    // with the last picture, and nothing can be asked of it anymore. The tab goes back to its
    // start page, as Close page does; the next page mounts a new view. Only while this view is
    // still the tab's: a view already replaced has nothing to close.
    const onGone = () => {
      if (view.current !== el || leaving) return
      // Destroyed before it was ever ready: main refused the view as it attached, because its
      // address breaks the Browser's own rules (file:, plain http off this computer). That says
      // so as a refused load over an open page does, instead of a start page without a word.
      if (!wasReady) {
        refused.current = true
        setLoading(false)
        setFailed({ url: first, reason: 'ERR_BLOCKED_BY_CLIENT', code: -20 })
        return
      }
      closePage()
    }
    const onTitle = (e: Event) => {
      const title = (e as Event & { title?: string }).title || undefined
      setTitle(title)
      if (title && session !== 'agent') titled(went, title)
    }
    const onIcon = (e: Event) => setIcon((e as Event & { favicons?: string[] }).favicons?.[0])
    const events: [string, (e: Event) => void][] = [
      ['page-title-updated', onTitle],
      ['page-favicon-updated', onIcon],
      ['did-attach', onAttach],
      ['dom-ready', onReady],
      ['did-start-loading', onStart],
      ['did-stop-loading', onStop],
      ['did-start-navigation', onGoing],
      ['did-navigate', onNavigate],
      ['did-navigate-in-page', onNavigate],
      ['did-fail-load', onFail],
      ['render-process-gone', onCrash],
      ['close', onGone],
      ['destroyed', onGone],
    ]
    for (const [name, handler] of events) el.addEventListener(name, handler)
    return () => {
      clearTimeout(naming)
      for (const [name, handler] of events) el.removeEventListener(name, handler)
    }
  }, [real, first, page?.mount])

  // A page that fills the window gives it back when another tab or chat comes up.
  useEffect(() => {
    if (!active && view.current && document.fullscreenElement === view.current)
      void document.exitFullscreen().catch(() => {})
  }, [active])

  // The view has a page to show: its white paper comes with it, not before (panel.css).
  const [painted, setPainted] = useState<number | null>(null)
  const [wasLoading, setWasLoading] = useState(false)
  if (loading !== wasLoading) {
    setWasLoading(loading)
    setLine(loading ? 'run' : 'done')
    if (loading) setRuns((n) => n + 1)
  }
  useLayoutEffect(() => {
    const el = progress.current
    if (line !== 'done' || !el) return
    const from = getComputedStyle(el).translate
    const finish = el.animate(
      reducedMotion()
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { translate: from, opacity: 1 },
            { translate: '0 0', opacity: 1, offset: 0.55 },
            { translate: '0 0', opacity: 0 },
          ],
      { duration: DONE_MS, easing: 'ease', fill: 'forwards' },
    )
    const timer = window.setTimeout(() => setLine(null), DONE_MS)
    return () => {
      clearTimeout(timer)
      finish.cancel()
    }
  }, [line])

  useEffect(() => {
    if (!active || first) return
    let alive = true
    const look = () =>
      void listPorts().then((found) => {
        if (alive) setPorts(found)
      })
    look()
    const timer = window.setInterval(look, PORTS_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [active, first])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      const held = (e.metaKey || e.ctrlKey) && !e.altKey
      if (held && !e.shiftKey && !e.defaultPrevented && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        field.current?.focus()
        field.current?.select()
      }
      // Find while focus is in this Browser's own bar (inside the page the shell sends it).
      const inPane = field.current?.closest('.yl-pane')?.contains(document.activeElement)
      if (held && e.key.toLowerCase() === 'f' && inPane && first) {
        e.preventDefault()
        openFind()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [active, first])

  // The page goes up to a top tab of its own and leaves this Browser: it is shown once, in the
  // tab (a page can't move between views, so the tab loads its address again), in the session
  // it ran in here: an agent's page stays the agent's there. A file of the chat's folder has an
  // address for this one view only: it can't be moved, and has no button for it.
  const movable = !!first && /^https?:\/\//i.test(url)
  const moveToTab = () => {
    if (!movable) return
    if (askTab({ page: 'browser', state: { url, session, ...(title ? { title } : {}) } }))
      closePage()
  }

  // A page that is up and answering can take notes; its view, for them, once it's ready.
  const notable = real && !!first && guest !== null && !failed && !trouble
  const [notesView, setNotesView] = useState<NoteView | null>(null)
  useEffect(() => setNotesView(guest !== null ? view.current : null), [guest])
  // A page that goes (closed, crashed, failed) ends the round.
  useEffect(() => {
    if (!notable) endNotes()
  }, [notable])

  // Critique (features/browser/critique.ts): the visible page's picture and a request naming the
  // taste skill go into the chat box; a chat whose agent takes no pictures is told instead.
  const [critiquing, setCritiquing] = useState(false)
  const critique = async () => {
    const el = notesView
    if (!el || critiquing) return
    if (!images) {
      setSaid(CRITIQUE_NO_PICTURES)
      return
    }
    endNotes()
    setCritiquing(true)
    try {
      // A page can make innerWidth a promise that never settles: past the time a healthy page
      // takes, the width is not known (as when the read fails) and Critique goes on without it.
      const width = pageWidth(
        await withinTime(el.executeJavaScript('innerWidth'), PAGE_ANSWER_MS).catch(() => undefined),
      )
      const picture = await pagePicture(el, { width: width ?? 1, height: 1 })
      handToBox(boxChat, critiqueParts(picture, el.getURL(), width))
      setSaid('Critique added to the chat box')
    } catch {
      setSaid('Couldn’t take a picture of this page')
    } finally {
      setCritiquing(false)
    }
  }

  // What is wanted now and then stands in a menu: the bar keeps its room for the address.
  const moreButton = useRef<HTMLButtonElement>(null)
  const [more, setMore] = useState<{ fromKeys: boolean } | null>(null)
  const extras: (Choice & { act: () => void })[] = [
    ...(notable
      ? [
          {
            id: 'critique',
            label: 'Critique',
            icon: <ReviewIcon />,
            ...(images ? {} : { detail: NO_PICTURES }),
            act: () => void critique(),
          },
          {
            id: 'find',
            label: 'Find on the page',
            icon: <SearchIcon />,
            end: MAC ? '⌘F' : 'Ctrl F',
            act: openFind,
          },
        ]
      : []),
    ...(movable && !tab && canAskTab()
      ? [{ id: 'tab', label: 'Open in a tab', icon: <NewTabIcon />, act: moveToTab }]
      : []),
    ...(movable
      ? [
          {
            id: 'outside',
            label: 'Open in your browser',
            icon: <ExternalIcon />,
            act: () => openOutside(url),
          },
        ]
      : []),
  ]

  const reload = () => {
    if (waiting && start) go(start.url, start.session)
    else if (trouble && real) restart()
    else if (loading) {
      asking.current = null
      view.current?.stop()
    } else if (failed) go(failed.url, session)
    else if (real) move(() => view.current?.reload())
    else if (frame.current) frame.current.src = url
  }

  // What lies over the page, or stands for it, fades off it instead of being cut.
  const over = useLinger(failed ? [failed] : NONE, overKey, OVER_OUT_MS)[0]
  const starting = useLinger(first ? NONE : waiting ? HELD : START, startKey, OVER_OUT_MS)[0]

  return (
    <>
      <header className="yl-pane__head yl-browser__head">
        <Tool label="Back" disabled={!nav.back} onClick={goBack}>
          <ArrowIcon />
        </Tool>
        <Tool label="Forward" disabled={!nav.forward} onClick={goForward}>
          <ArrowIcon forward />
        </Tool>
        <Tool label={loading ? 'Stop' : 'Reload'} disabled={!first && !waiting} onClick={reload}>
          {loading ? <StopIcon /> : <RefreshIcon />}
        </Tool>
        <form className="yl-address" data-editing={editing || undefined} onSubmit={submit}>
          {line && <span ref={progress} className="yl-progress" key={runs} />}
          <BrowserIcon size={14} />
          {agentPage && (
            <span className="yl-address__session" title={AGENT_TIP} aria-hidden>
              {AGENT_WORD}
            </span>
          )}
          <span className="yl-address__box">
            <input
              ref={field}
              className="yl-address__field"
              data-rest={rest ? true : undefined}
              value={address}
              placeholder="Search or enter address"
              spellCheck={false}
              autoCapitalize="off"
              aria-label={agentPage ? `Address (${AGENT_WORD})` : 'Address'}
              aria-describedby={agentPage ? tipId : undefined}
              onChange={(e) => {
                typed.current = true
                setAddress(e.target.value)
              }}
              onFocus={(e) => {
                typed.current = false
                setEditing(true)
                if (url) showAddress(shownIn(url, session) ? url : '')
                requestAnimationFrame(() => e.target.select())
              }}
              onBlur={() => {
                setEditing(false)
                if (url) showAddress(shownIn(url, session))
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  // Spent on the address: it stops no agent (ChatView).
                  e.preventDefault()
                  showAddress(url ? shownIn(url, session) : '')
                  e.currentTarget.blur()
                  if (ready.current) view.current?.focus()
                }
              }}
            />
            {rest && (
              <span className="yl-address__rest" aria-hidden>
                <span className="yl-address__host">
                  <bdi>{rest.host}</bdi>
                </span>
                <span className="yl-address__path">{rest.rest}</span>
              </span>
            )}
          </span>
          {agentPage && (
            <span id={tipId} className="yl-sr">
              {AGENT_TIP}
            </span>
          )}
          {first && !editing && <ZoomLevel factor={zoom} onReset={() => zoomPage('zoomReset')} />}
        </form>
        {real && (
          <span className="yl-browser__close" data-shown={notable || undefined} inert={!notable}>
            <Tool
              label={notesOn ? 'Stop taking notes' : 'Notes on the page'}
              pressed={notesOn}
              onClick={() => (notesOn ? endNotes() : setNotesOn(true))}
            >
              <PencilIcon />
            </Tool>
          </span>
        )}
        <span
          className="yl-browser__close"
          data-shown={extras.length > 0 || undefined}
          inert={extras.length === 0}
        >
          <Tool
            ref={moreButton}
            label="More"
            menu={more !== null}
            onClick={(e) => setMore(more ? null : { fromKeys: e.detail === 0 })}
          >
            <MoreIcon />
          </Tool>
        </span>
        <span className="yl-browser__close" data-shown={!!first || undefined} inert={!first}>
          <Tool label="Close page" onClick={closePage}>
            <CloseIcon />
          </Tool>
        </span>
      </header>
      <ChoiceMenu
        open={more !== null && extras.length > 0}
        fromKeys={more?.fromKeys ?? false}
        anchor={moreButton}
        label="More for this page"
        width={236}
        twoLine
        choices={extras}
        value=""
        onPick={(id) => {
          setMore(null)
          extras.find((one) => one.id === id)?.act()
        }}
        onClose={(returnFocus) => {
          setMore(null)
          if (returnFocus) moreButton.current?.focus({ preventScroll: true })
        }}
      />
      <AgentBar use={agent.use} onStop={agent.stop} />
      <PageBar
        says={
          unsaved?.left
            ? { words: 'Press again to leave' }
            : unsaved
              ? {
                  words: 'Leave without saving?',
                  other: { label: 'Stay', onClick: () => setUnsaved(null) },
                  act: { label: 'Leave', onClick: () => void leave() },
                }
              : refusedLink === null
                ? null
                : {
                    words: 'This link can’t open here',
                    about: refusedLink,
                    act: outside(refusedLink, () => setRefusedLink(null)),
                  }
        }
      />
      <NotesBar on={notesOn} round={round} images={images} said={said} onDone={endNotes} />
      {real && (
        <FindBar
          key={page?.mount}
          view={view}
          open={find.open && !!first}
          ask={find.ask}
          onClose={() => {
            setFind((was) => ({ ...was, open: false }))
            view.current?.focus()
          }}
        />
      )}
      <div className="yl-pane__body yl-browser">
        {first &&
          (real ? (
            <webview
              key={page?.mount}
              ref={(el) => {
                view.current = el as Webview | null
              }}
              className="yl-browser__view"
              data-painted={painted === page?.mount || undefined}
              src={first}
              partition={SESSION_PARTITION[session]}
            />
          ) : (
            <iframe
              ref={frame}
              className="yl-browser__view"
              data-painted={painted === page?.mount || undefined}
              src={first}
              title="Browser"
              onLoad={() => {
                setLoading(false)
                if (page) setPainted(page.mount)
              }}
            />
          ))}
        {notesOn && notable && notesView && (
          <PageNotes
            key={page?.mount}
            view={notesView}
            images={images}
            onNotes={setRound}
            onExit={endNotes}
          />
        )}
        {over && (
          <div
            key={over.key}
            className="yl-browser__over"
            data-gone={over.gone || undefined}
            inert={over.gone}
          >
            <Empty
              {...loadFailure(over.item.code, over.item.reason, over.item.url)}
              action={
                (over.item.code === -20 && outside(over.item.url)) || {
                  label: 'Try again',
                  icon: <RefreshIcon />,
                  onClick: () => go(over.item.url, session),
                }
              }
            />
          </div>
        )}
        {trouble && first && !failed && (
          <div className="yl-browser__over">
            <Empty
              title={TROUBLE[trouble].title}
              detail={TROUBLE[trouble].detail}
              action={{ label: 'Reload', icon: <RefreshIcon />, onClick: restart }}
            />
          </div>
        )}
        {starting && (
          <StartPage
            ports={ports}
            onOpen={go}
            waiting={starting.item === 'held'}
            gone={starting.gone}
          />
        )}
      </div>
      {real && <Downloads />}
      {real && <FullScreenNote view={view} />}
    </>
  )
}

function ServerIcon({ port }: { port: number }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <BrowserIcon size={14} />
  return (
    <img
      className="yl-start__favicon"
      src={`http://localhost:${port}/favicon.ico`}
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
    />
  )
}

/** Said under "Open a page" for a tab held back because its page froze the window last time. */
export const WAITING_DETAIL =
  'This page froze the window last time, so it waits. Press Enter in the address or Reload to load it.'

const NONE: readonly never[] = []
const START: readonly string[] = ['start']
const HELD: readonly string[] = ['held']
/** One page either way, whose words are what it last said as it leaves. */
const startKey = () => 'start'
const overKey = (one: { url: string; code: number }) => `${one.code} ${one.url}`
const OVER_OUT_MS = 120

function StartPage({
  ports,
  onOpen,
  waiting,
  gone,
}: {
  ports: { port: number; command: string }[] | null
  onOpen: (url: string) => void
  waiting: boolean
  /** On its way out, over the page that opens. */
  gone: boolean
}) {
  return (
    <div className="yl-start" data-gone={gone || undefined} inert={gone}>
      <div className="yl-start__intro">
        <p className="yl-empty__title">Open a page</p>
        <p className="yl-empty__detail">
          {waiting
            ? WAITING_DETAIL
            : ports?.length
              ? 'Type an address above, or pick what runs on this computer.'
              : 'Type an address above.'}
        </p>
      </div>
      <h3 className="yl-start__heading">Running here</h3>
      {ports === null ? null : ports.length === 0 ? (
        <p className="yl-start__none yl-arrive">
          Nothing right now. A page you or the agent start on this computer shows up here.
        </p>
      ) : (
        <div className="yl-start__list yl-arrive">
          {ports.map(({ port, command }) => (
            <button
              key={port}
              className="yl-row yl-start__row"
              onClick={() => onOpen(`http://localhost:${port}`)}
            >
              <span className="yl-row__icon">
                <ServerIcon port={port} />
              </span>
              <span className="yl-start__port">localhost:{port}</span>
              <span className="yl-start__command">{command}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
