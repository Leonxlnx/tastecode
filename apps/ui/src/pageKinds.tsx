/**
 * The kinds of page a top tab can hold (PageTabs.tsx). A tab is an id, a page and a right
 * panel; its page says which kind it is (`new-chat`, `chat:<id>`, `settings`, ...), and a kind
 * may keep a small state of its own on the tab that comes back after a restart. The strip,
 * its keys, the window menu's tab entries, saving over a restart and the rule that a visited
 * tab stays mounted read the kind and nothing else, so a new kind is one entry here and its
 * page in pages/NewDesign.tsx.
 */
import type { ReactNode } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { listed, runningLook } from './chats'
import { ChatIcon, FailedIcon, RunningIcon, SettingsIcon, WaitingIcon } from './icons'
import { PullRequestIcon } from './pages/NavIcons'
import { NewChatIcon } from './pages/NewChatIcon'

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

const CHAT: PageKind = {
  id: 'chat',
  owns: (page) => /^chat:[\w-]{1,64}$/.test(page),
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

export const PAGE_KINDS: readonly PageKind[] = [NEW_CHAT, CHAT, SETTINGS, PULL_REQUESTS]

/** The kind a page is, if it's one this window knows. */
export const kindOf = (page: string): PageKind | undefined =>
  PAGE_KINDS.find((kind) => kind.owns(page))

/** What a tab shows; a page no kind owns shows as New chat. */
export const shownOf = (page: string, state: TabState | undefined, chats: ChatSummary[]) =>
  (kindOf(page) ?? NEW_CHAT).shown(page, state, chats)
