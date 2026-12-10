import { useEffect, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { useChats } from './chat/store'
import { listed, runningLook } from './chats'
import { ChatIcon, FailedIcon, PlusIcon, RunningIcon, SettingsIcon, WaitingIcon } from './icons'
import { CloseIcon, PullRequestIcon } from './pages/NavIcons'
import { NewChatIcon } from './pages/NewChatIcon'
import { SwapText } from './pages/SwapText'
import { MoreTabs } from './MoreTabs'
import { isTab, type PanelState } from './RightPanel'
import { moved, useTabDrag, useTabStrip } from './tabs'
import { Tip } from './Tip'

/** A tab's right panel: open or shut, its tools' tabs and the one up, the chat hidden. (Its
    width is the same for every tab: RightPanel.tsx keeps it.) */
export type TabPanel = Omit<PanelState, 'width'>
export const SHUT: TabPanel = { open: false, tabs: [], pane: null, wide: false }

/** A tab: its own id (kept while it's open, whatever page it turns to), the page on it
    (`new-chat`, `chat:<id>`, `settings`, or a module's id) and its right panel. */
export type PageTab = { id: string; page: string; panel?: TabPanel }
export type Pages = { tabs: PageTab[]; on: string }

const KEY = 'yolren.tabs'
const NAMES: Record<string, string> = {
  'new-chat': 'New chat',
  'pull-requests': 'Pull requests',
  settings: 'Settings',
}
const MAC = navigator.userAgent.includes('Mac')

const lastOn = new Map<string, string>()

let made = 0
function newId(tabs: PageTab[]) {
  let id: string
  do id = `t${++made}`
  while (tabs.some((tab) => tab.id === id))
  return id
}

export const chatOf = (page: string) => (page.startsWith('chat:') ? page.slice(5) : null)
const valid = (page: unknown): page is string =>
  typeof page === 'string' && (page in NAMES || /^chat:[\w-]{1,64}$/.test(page))

function panelOf(value: unknown): TabPanel | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Partial<TabPanel>
  const tabs = Array.isArray(raw.tabs) ? [...new Set(raw.tabs.filter(isTab))] : []
  const pane = raw.pane && tabs.includes(raw.pane) ? raw.pane : (tabs[0] ?? null)
  return { open: raw.open === true, tabs, pane, wide: raw.open === true && raw.wide === true }
}

const fresh = (): Pages => {
  const tab = { id: newId([]), page: 'new-chat' }
  return { tabs: [tab], on: tab.id }
}

export function loadPages(): Pages {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as {
      tabs?: unknown
      on?: unknown
    } | null
    const tabs: PageTab[] = []
    let on = ''
    const list = Array.isArray(saved?.tabs) ? saved.tabs : []
    list.forEach((each: unknown, at: number) => {
      const kept = (typeof each === 'string' ? { page: each } : (each ?? {})) as {
        page?: unknown
        panel?: unknown
      }
      const page = kept.page
      if (!valid(page)) return
      const panel = panelOf(kept.panel)
      const tab: PageTab = { id: newId(tabs), page, ...(panel ? { panel } : {}) }
      tabs.push(tab)
      if (at === saved?.on) on = tab.id
    })
    if (tabs.length) return { tabs, on: on || tabs[0]!.id }
  } catch {}
  return fresh()
}

export function savePages(pages: Pages) {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        tabs: pages.tabs.map(({ page, panel }) => ({ page, panel })),
        on: pages.tabs.findIndex((tab) => tab.id === pages.on),
      }),
    )
  } catch {}
}

export const pageOn = (pages: Pages) =>
  pages.tabs.find((tab) => tab.id === pages.on)?.page ?? 'new-chat'

export function goTo(pages: Pages, page: string): Pages {
  const there = pages.tabs.find((tab) => tab.page === page)
  if (there) return there.id === pages.on ? pages : { ...pages, on: there.id }
  return turnTo(pages, pages.on, page)
}

export function turnTo(pages: Pages, id: string, page: string): Pages {
  if (!pages.tabs.some((tab) => tab.id === id && tab.page !== page)) return pages
  return { ...pages, tabs: pages.tabs.map((tab) => (tab.id === id ? { ...tab, page } : tab)) }
}

export function openTab(pages: Pages, page: string, last = false): Pages {
  const tab = { id: newId(pages.tabs), page }
  const at = last ? pages.tabs.length : pages.tabs.findIndex((one) => one.id === pages.on) + 1
  return { tabs: [...pages.tabs.slice(0, at), tab, ...pages.tabs.slice(at)], on: tab.id }
}

export const moveTab = (pages: Pages, id: string, to: number): Pages => ({
  ...pages,
  tabs: moved(
    pages.tabs,
    pages.tabs.findIndex((tab) => tab.id === id),
    to,
  ),
})

export function withPanel(pages: Pages, id: string, change: Partial<TabPanel>): Pages {
  return {
    ...pages,
    tabs: pages.tabs.map((tab) =>
      tab.id === id ? { ...tab, panel: { ...(tab.panel ?? SHUT), ...change } } : tab,
    ),
  }
}

export function closeTab(pages: Pages, id: string): Pages {
  const at = pages.tabs.findIndex((tab) => tab.id === id)
  if (at < 0) return pages
  const tabs = pages.tabs.filter((tab) => tab.id !== id)
  if (tabs.length === 0) return fresh()
  const on = pages.on === id ? (tabs[at] ?? tabs[at - 1])!.id : pages.on
  return { tabs, on }
}

export function withoutChats(pages: Pages, gone: (chat: string) => boolean): Pages {
  let next = pages
  for (const tab of pages.tabs) {
    const chat = chatOf(tab.page)
    if (!chat || !gone(chat)) continue
    next = tab.id === next.on ? turnTo(next, tab.id, 'new-chat') : closeTab(next, tab.id)
  }
  return next
}

function shownOf(
  page: string,
  chats: ChatSummary[],
): { label: string; icon: ReactNode; look: string } {
  const id = chatOf(page)
  if (id) {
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
  }
  const label = NAMES[page] ?? 'New chat'
  if (page === 'settings') return { label, look: page, icon: <SettingsIcon /> }
  if (page === 'pull-requests') return { label, look: page, icon: <PullRequestIcon size={16} /> }
  return { label, look: 'new-chat', icon: <NewChatIcon size={16} /> }
}

const keysFor = (at: number) => (at < 9 ? (MAC ? `⌘${at + 1}` : `Ctrl ${at + 1}`) : undefined)
export const NEW_TAB_KEYS = MAC ? '⌘T' : 'Ctrl T'

export function PageTabs({
  pages,
  corner,
  hidden,
  onPick,
  onClose,
  onNew,
  onMove,
}: {
  pages: Pages
  corner: RefObject<HTMLElement | null>
  hidden: boolean
  onPick: (id: string) => void
  onClose: (id: string) => void
  onNew: () => void
  onMove: (id: string, to: number) => void
}) {
  const chats = useChats()
  const ids = pages.tabs.map((tab) => tab.id)
  const { list, mark, drawn, folded } = useTabStrip(ids, pages.on, corner)
  const drag = useTabDrag(list, mark, corner, ids, onMove)
  const pageOf = (id: string) => pages.tabs.find((tab) => tab.id === id)?.page ?? lastOn.get(id)
  useEffect(() => {
    for (const tab of pages.tabs) lastOn.set(tab.id, tab.page)
  })

  const close = (id: string) => {
    const focused = document.activeElement?.id === `yl-mtab-${id}`
    onClose(id)
    if (focused)
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('.yl-mtabs [role="tab"][aria-selected="true"]')
          ?.focus(),
      )
  }

  const onKey = (e: KeyboardEvent) => {
    const at = ids.indexOf(pages.on)
    let next: string | undefined
    if (e.key === 'ArrowRight') next = ids[(at + 1) % ids.length]
    else if (e.key === 'ArrowLeft') next = ids[(at - 1 + ids.length) % ids.length]
    else if (e.key === 'Home') next = ids[0]
    else if (e.key === 'End') next = ids[ids.length - 1]
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      close(pages.on)
      return
    }
    if (!next) return
    e.preventDefault()
    onPick(next)
    requestAnimationFrame(() => document.getElementById(`yl-mtab-${next}`)?.focus())
  }

  return (
    <nav className="nd-views yl-mtabs" aria-label="Tabs" inert={hidden}>
      <div
        ref={list}
        className="yl-ptabs__list"
        role="tablist"
        onKeyDown={onKey}
        onClickCapture={drag.onClickCapture}
      >
        <span ref={mark} className="yl-on" aria-hidden>
          <span className="yl-on__l" />
          <span className="yl-on__m" />
          <span className="yl-on__r" />
        </span>
        {drawn.map(({ id, gone, place }) => {
          const { label, icon, look } = shownOf(pageOf(id) ?? 'new-chat', chats)
          const on = id === pages.on
          if (gone)
            return (
              <div
                key={id}
                className="yl-ptab"
                data-tab={id}
                data-leaving=""
                inert
                style={{ order: place }}
              >
                <span className="yl-ptab__main">
                  <span className="yl-ptab__icon">{icon}</span>
                  <span className="yl-ptab__label">{label}</span>
                </span>
              </div>
            )
          return (
            <div
              key={id}
              className="yl-ptab"
              data-tab={id}
              data-on={on || undefined}
              style={{ order: place }}
              onPointerDown={(e) => drag.onPointerDown(e, id)}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault()
              }}
              onAuxClick={(e) => {
                if (e.button === 1) close(id)
              }}
            >
              <button
                id={`yl-mtab-${id}`}
                className="yl-ptab__main"
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                onClick={() => onPick(id)}
              >
                <span key={look} className="yl-ptab__icon" data-fresh="">
                  {icon}
                </span>
                <span className="yl-ptab__label">
                  <SwapText text={label} />
                </span>
                <Tip label={label} keys={keysFor(ids.indexOf(id))} />
              </button>
              <button
                className="yl-ptab__close"
                tabIndex={-1}
                aria-label={`Close ${label}`}
                onClick={() => close(id)}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          )
        })}
      </div>
      <MoreTabs
        tabs={folded.map((id) => {
          const { label, icon } = shownOf(pageOf(id) ?? 'new-chat', chats)
          return { id, label, icon }
        })}
        onPick={onPick}
      />
      <button className="nd-top__icon yl-ptabs__add" aria-label="New tab" onClick={onNew}>
        <PlusIcon />
        <Tip label="New tab" keys={NEW_TAB_KEYS} />
      </button>
    </nav>
  )
}
