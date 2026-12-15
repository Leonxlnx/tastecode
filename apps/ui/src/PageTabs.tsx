import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useChats } from './chat/store'
import { ChoiceMenu } from './ChoiceMenu'
import { BrowserIcon, PlusIcon, TerminalIcon } from './icons'
import { NewChatIcon } from './pages/NewChatIcon'
import { chatOf, kindOf, shownOf, type TabState } from './pageKinds'
import { CloseIcon } from './pages/NavIcons'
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
    (`new-chat`, `chat:<id>`, `settings`, or a module's id: its kind, pageKinds.tsx), its
    right panel, and its kind's own state, if the kind keeps one. */
export type PageTab = { id: string; page: string; panel?: TabPanel; state?: TabState }
export type Pages = { tabs: PageTab[]; on: string }

const KEY = 'yolren.tabs'
const MAC = navigator.userAgent.includes('Mac')

// What a tab showed, while it slides away after it closed.
const lastOn = new Map<string, string>()
const lastState = new Map<string, TabState>()

let made = 0
function newId(tabs: PageTab[]) {
  let id: string
  do id = `t${++made}`
  while (tabs.some((tab) => tab.id === id))
  return id
}

export { chatOf }
const valid = (page: unknown): page is string => typeof page === 'string' && !!kindOf(page)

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
        state?: unknown
      }
      const page = kept.page
      if (!valid(page)) return
      const panel = panelOf(kept.panel)
      const state = kindOf(page)?.restore?.(kept.state)
      const tab: PageTab = {
        id: newId(tabs),
        page,
        ...(panel ? { panel } : {}),
        ...(state ? { state } : {}),
      }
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
        tabs: pages.tabs.map(({ page, panel, state }) => ({ page, panel, state })),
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
  // A tab that keeps its page (a Browser) isn't replaced: the page opens in a tab of its own.
  if (kindOf(pageOn(pages))?.keeps) return openTab(pages, page)
  return turnTo(pages, pages.on, page)
}

export function turnTo(pages: Pages, id: string, page: string): Pages {
  if (!pages.tabs.some((tab) => tab.id === id && tab.page !== page)) return pages
  return {
    ...pages,
    tabs: pages.tabs.map((tab) => {
      if (tab.id !== id) return tab
      // Its state was its old kind's.
      const { state: _state, ...rest } = tab
      return kindOf(page) === kindOf(tab.page) ? { ...tab, page } : { ...rest, page }
    }),
  }
}

export function openTab(pages: Pages, page: string, last = false, state?: TabState): Pages {
  const tab: PageTab = { id: newId(pages.tabs), page, ...(state ? { state } : {}) }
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

/** A tab's kind's own state, replaced (none: dropped). */
export function withState(pages: Pages, id: string, state: TabState | undefined): Pages {
  const tab = pages.tabs.find((one) => one.id === id)
  if (!tab || tab.state === state) return pages
  return {
    ...pages,
    tabs: pages.tabs.map((one) => {
      if (one.id !== id) return one
      const { state: _was, ...rest } = one
      return state ? { ...rest, state } : rest
    }),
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

/** A tab the user closed, as it was: what it held and where it stood. */
export type ClosedTab = Omit<PageTab, 'id'> & { at: number }

/** How many closed tabs are kept to reopen (for this run of the app only). */
export const CLOSED_KEPT = 20

/** The closed tabs with one more on top; a New chat or Settings tab is not kept (nothing to get back). */
export function rememberClosed(closed: ClosedTab[], pages: Pages, id: string): ClosedTab[] {
  const at = pages.tabs.findIndex((tab) => tab.id === id)
  const tab = pages.tabs[at]
  if (!tab || tab.page === 'new-chat' || tab.page === 'settings') return closed
  const { id: _id, ...kept } = tab
  return [...closed, { ...kept, at }].slice(-CLOSED_KEPT)
}

/** The last closed tab back at its place (or the end) and up; null when none is kept. */
export function reopenTab(
  pages: Pages,
  closed: ClosedTab[],
): { pages: Pages; closed: ClosedTab[] } | null {
  const last = closed.at(-1)
  if (!last) return null
  const { at, ...kept } = last
  const tab: PageTab = { ...kept, id: newId(pages.tabs) }
  const place = Math.min(at, pages.tabs.length)
  return {
    pages: { tabs: [...pages.tabs.slice(0, place), tab, ...pages.tabs.slice(place)], on: tab.id },
    closed: closed.slice(0, -1),
  }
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

const keysFor = (at: number) => (at < 9 ? (MAC ? `⌘${at + 1}` : `Ctrl ${at + 1}`) : undefined)
export const NEW_TAB_KEYS = MAC ? '⌘T' : 'Ctrl T'

/** What a new tab can hold, as the strip's + offers it. */
const NEW_TAB_CHOICES = [
  { id: 'new-chat', label: 'New chat', Icon: NewChatIcon, keys: NEW_TAB_KEYS },
  { id: 'browser', label: 'Browser', Icon: BrowserIcon, keys: undefined },
  { id: 'terminal', label: 'Terminal', Icon: TerminalIcon, keys: undefined },
] as const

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
  onNew: (page?: string) => void
  onMove: (id: string, to: number) => void
}) {
  // The new tab's choice: what the next tab holds (New tab's key opens New chat at once).
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const chats = useChats()
  const ids = pages.tabs.map((tab) => tab.id)
  const { list, mark, drawn, folded } = useTabStrip(ids, pages.on, corner)
  const drag = useTabDrag(list, mark, corner, ids, onMove)
  const pageOf = (id: string) => pages.tabs.find((tab) => tab.id === id)?.page ?? lastOn.get(id)
  const stateOf = (id: string) => {
    const tab = pages.tabs.find((one) => one.id === id)
    return tab ? tab.state : lastState.get(id)
  }
  useEffect(() => {
    for (const tab of pages.tabs) {
      lastOn.set(tab.id, tab.page)
      if (tab.state) lastState.set(tab.id, tab.state)
      else lastState.delete(tab.id)
    }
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
          const { label, icon, look } = shownOf(pageOf(id) ?? 'new-chat', stateOf(id), chats)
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
          const { label, icon } = shownOf(pageOf(id) ?? 'new-chat', stateOf(id), chats)
          return { id, label, icon }
        })}
        onPick={onPick}
      />
      <button
        ref={plus}
        className="nd-top__icon yl-ptabs__add"
        aria-label="New tab"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
      >
        <PlusIcon />
        {!menu && <Tip label="New tab" keys={NEW_TAB_KEYS} />}
      </button>
      <ChoiceMenu
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={plus}
        label="New tab"
        width={MAC ? 240 : 260}
        iconMid={14}
        choices={NEW_TAB_CHOICES.map(({ id, label, Icon, keys }) => ({
          id,
          label,
          icon: <Icon size={16} />,
          ...(keys ? { end: keys } : {}),
        }))}
        value=""
        onPick={(id) => onNew(id)}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) plus.current?.focus({ preventScroll: true })
        }}
      />
    </nav>
  )
}
