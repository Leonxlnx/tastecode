/**
 * The kinds of page a top tab can hold (PageTabs.tsx). A tab is an id, a page and a right
 * panel; its page says which kind it is (`new-chat`, `chat:<id>`, `settings`, ...), and a kind
 * may keep a small state of its own on the tab that comes back after a restart. The strip,
 * its keys, the window menu's tab entries, saving over a restart and the rule that a visited
 * tab stays mounted read the kind and nothing else, so a new kind is one entry here and its
 * page in pages/NewDesign.tsx.
 */
import { useState, type ReactNode } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { listed, runningLook } from './chats'
import {
  BrowserIcon,
  ChatIcon,
  FailedIcon,
  RunningIcon,
  SettingsIcon,
  TerminalIcon,
  WaitingIcon,
} from './icons'
import { faceOf, useMe } from './me'
import { PullRequestIcon } from './pages/NavIcons'
import { NewChatIcon } from './pages/NewChatIcon'
import { WAITING_WORDS } from './features/waiting/items'

/** A kind's own state on a tab: plain data, saved with the tab as it is. */
export type TabState = Readonly<Record<string, unknown>>

/** What a tab shows: its words, its icon, and the look its icon is swapped on. */
export type TabShown = { label: string; icon: ReactNode; look: string }

export type PageKind = {
  id: string
  /** Whether a page, as saved, is this kind's. */
  owns: (page: string) => boolean
  /** What its tab shows. */
  shown: (page: string, state: TabState | undefined, chats: ChatSummary[]) => TabShown
  /** Whether its page stays mounted, once visited, while another tab is up. */
  stays: boolean
  /** Whether a tab of this kind keeps its page: a page asked for while it is up (a chat picked in
      the sidebar, Pull requests) opens in a new tab instead of replacing it. */
  keeps?: boolean
  /** The page's `data-page` in the window, if it has one. */
  dataPage?: string
  /** Its state as read back after a restart: undefined for none (or nothing readable). */
  restore?: (raw: unknown) => TabState | undefined
}

export const chatOf = (page: string) => (page.startsWith('chat:') ? page.slice(5) : null)

const NEW_CHAT: PageKind = {
  id: 'new-chat',
  owns: (page) => page === 'new-chat',
  shown: () => ({ label: 'New chat', look: 'new-chat', icon: <NewChatIcon size={16} /> }),
  stays: true,
}

/** The longest chat id a saved tab is read back with. */
const CHAT_ID_MAX = 512

const CHAT: PageKind = {
  id: 'chat',
  // A chat's id is whatever the server says: an imported chat's holds colons and the other
  // agent's own id (`external:codex:...`), so only an empty or endless one is refused.
  owns: (page) => {
    const id = chatOf(page)
    return id !== null && id.length > 0 && id.length <= CHAT_ID_MAX
  },
  shown: (page, _state, chats) => {
    const id = chatOf(page)!
    const chat = chats.find((one) => one.id === id)
    const status = chat ? listed(chat).status : null
    return {
      label: chat?.title ?? 'Chat',
      look: status ?? 'chat',
      icon:
        status === 'running' ? (
          <RunningIcon {...runningLook(id)} />
        ) : status === 'waiting' ? (
          <WaitingIcon />
        ) : status === 'failed' ? (
          <FailedIcon />
        ) : status === 'ready' ? (
          <span className="yl-dot" />
        ) : (
          <ChatIcon />
        ),
    }
  },
  stays: true,
  dataPage: 'chat',
}

const SETTINGS: PageKind = {
  id: 'settings',
  owns: (page) => page === 'settings',
  shown: () => ({ label: 'Settings', look: 'settings', icon: <SettingsIcon /> }),
  // Settings is drawn afresh each time it comes up.
  stays: false,
  dataPage: 'settings',
}

const PULL_REQUESTS: PageKind = {
  id: 'pull-requests',
  owns: (page) => page === 'pull-requests',
  shown: () => ({
    label: 'Pull requests',
    look: 'pull-requests',
    icon: <PullRequestIcon size={16} />,
  }),
  stays: true,
  dataPage: 'pull-requests',
}

/** Everything that waits for you across the chats (features/waiting). */
const WAITING: PageKind = {
  id: 'waiting',
  owns: (page) => page === 'waiting',
  shown: () => ({ label: WAITING_WORDS.title, look: 'waiting', icon: <WaitingIcon /> }),
  stays: true,
  // A chat opened from it opens beside it: the list stays up for the next one.
  keeps: true,
  dataPage: 'waiting',
}

/** The profile's tab shows the user's picture (the designer's 551b32f). */
function ProfileFace() {
  const face = faceOf(useMe())
  return <span className="yl-ptab__face" style={{ backgroundImage: `url(${face})` }} />
}

const PROFILE: PageKind = {
  id: 'profile',
  owns: (page) => page === 'profile',
  shown: () => ({ label: 'Profile', look: 'profile', icon: <ProfileFace /> }),
  // Like Settings, drawn afresh each time it comes up.
  stays: false,
  dataPage: 'profile',
}

/**
 * A Browser tab's state: the page it shows (none: its start page), the session that page runs
 * in (the user's, or an agent's page that was moved here and stays the agent's), and the
 * page's title and icon for the tab. Its address and session come back after a restart; what
 * was typed into the page does not. `flooded`: the page at that address flooded its console
 * (the shell slowed it down or ended it), so after a restart it waits for the user instead of
 * loading by itself (panel/Browser.tsx); kept only while it is the tab's address.
 */
export type BrowserTabState = {
  url?: string
  session?: 'user' | 'agent'
  title?: string
  icon?: string
  flooded?: string
}

const MOST_URL = 4096
const MOST_TITLE = 300

export function browserStateOf(state: TabState | undefined): BrowserTabState {
  const raw = (state ?? {}) as Record<string, unknown>
  const url =
    typeof raw['url'] === 'string' &&
    raw['url'].length <= MOST_URL &&
    /^https?:\/\//i.test(raw['url'])
      ? raw['url']
      : undefined
  if (!url) return {}
  const title =
    typeof raw['title'] === 'string' && raw['title'].trim()
      ? raw['title'].slice(0, MOST_TITLE)
      : undefined
  const icon = typeof raw['icon'] === 'string' ? raw['icon'] : undefined
  const flooded = raw['flooded'] === url
  return {
    url,
    session: raw['session'] === 'agent' ? 'agent' : 'user',
    ...(title ? { title } : {}),
    ...(icon ? { icon } : {}),
    ...(flooded ? { flooded: url } : {}),
  }
}

/**
 * A page's own icon, where the window may draw it: the window's content rules allow pictures
 * from this machine's servers and data only (apps/ui/index.html), so any other site's tab has
 * the Browser's icon. One that fails to load has it too.
 */
export const drawableIcon = (icon: string | undefined) =>
  !!icon &&
  icon.length <= MOST_URL &&
  (/^data:image\//i.test(icon) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(icon))

function PageIcon({ icon }: { icon: string | undefined }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (!icon || !drawableIcon(icon) || failed === icon) return <BrowserIcon size={16} />
  return (
    <img
      className="yl-ptab__favicon"
      src={icon}
      alt=""
      width={16}
      height={16}
      draggable={false}
      onError={() => setFailed(icon)}
    />
  )
}

const hostOf = (url: string) => /^https?:\/\/([^/?#]*)/i.exec(url)?.[1] ?? url

const BROWSER: PageKind = {
  id: 'browser',
  owns: (page) => page === 'browser',
  shown: (_page, state) => {
    const { url, title, icon } = browserStateOf(state)
    return {
      label: title ?? (url ? hostOf(url) : 'Browser'),
      look: 'browser',
      icon: <PageIcon icon={icon} />,
    }
  },
  stays: true,
  keeps: true,
  dataPage: 'browser',
  restore: (raw) => {
    const { url, session, title, flooded } = browserStateOf(raw as TabState | undefined)
    return url
      ? { url, session, ...(title ? { title } : {}), ...(flooded ? { flooded } : {}) }
      : undefined
  },
}

/**
 * A Terminal tab: the right panel's Terminal at the size of the page, its shells in the
 * project's folder. It keeps no state: a shell can't outlive the app, so after a restart the
 * tab is back with a new shell, as the panel's Terminal is.
 */
const TERMINAL: PageKind = {
  id: 'terminal',
  owns: (page) => page === 'terminal',
  shown: () => ({ label: 'Terminal', look: 'terminal', icon: <TerminalIcon size={16} /> }),
  stays: true,
  keeps: true,
  dataPage: 'terminal',
}

export const PAGE_KINDS: readonly PageKind[] = [
  NEW_CHAT,
  CHAT,
  SETTINGS,
  PULL_REQUESTS,
  WAITING,
  PROFILE,
  BROWSER,
  TERMINAL,
]

/** The kind a page is, if it's one this window knows. */
export const kindOf = (page: string): PageKind | undefined =>
  PAGE_KINDS.find((kind) => kind.owns(page))

/** What a tab shows; a page no kind owns shows as New chat. */
export const shownOf = (page: string, state: TabState | undefined, chats: ChatSummary[]) =>
  (kindOf(page) ?? NEW_CHAT).shown(page, state, chats)
