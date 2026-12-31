import { useEffect, useState, type KeyboardEvent, type RefObject } from 'react'
import { renameChat, useChats } from './chat/store'
import { holdsDraft } from './features/drafts/kept'
import { useKeys } from './features/shortcuts/keys'
import { PlusIcon } from './icons'
import { chatOf, kindOf, shownOf, type TabState } from './pageKinds'
import { CloseIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { MoreTabs } from './MoreTabs'
import { NameField } from './NameField'
import { isTab, type PanelState } from './RightPanel'
import { shellBridge } from './shell'
import { LABEL_MAX, moved, useTabDrag, useTabStrip } from './tabs'
import { Tip } from './Tip'

/** A tab's right panel: open or shut, its tools' tabs and the one up, the chat hidden. (Its
    width is the same for every tab: RightPanel.tsx keeps it.) */
export type TabPanel = Omit<PanelState, 'width' | 'browser'>
export const SHUT: TabPanel = { open: false, tabs: [], pane: null, wide: false }

/** A tab: its own id (kept while it's open, whatever page it turns to), the page on it
    (`new-chat`, `chat:<id>`, `settings`, or a module's id: its kind, pageKinds.tsx), its
    right panel, and its kind's own state, if the kind keeps one. A New chat tab has a key of
    its own for what is typed there and not sent (features/drafts), the same after a restart. */
export type PageTab = {
  id: string
  page: string
  panel?: TabPanel
  state?: TabState
  draft?: string
}
/** `left`: the draft keys of New chat tabs that closed or turned to another page, last one last.
    What still holds something there comes back in the next New chat tab. `closed`: the tabs closed
    since the app started and where they stood, last one last (`reopenTab`). */
export type Pages = {
  tabs: PageTab[]
  on: string
  left?: string[]
  closed?: { tab: PageTab; at: number }[]
}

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

/** The key New chat tabs shared before each had its own: what was typed then, or in the classic
    client, is there, for the first one that has none. */
const SHARED = ''

/** A draft key for a tab that turns to New chat, out of those left behind: the last that holds
    something, else the last at all, else a new one. The last stays among them if it isn't the one:
    its box may go in this same moment, and what it holds isn't known until it has. */
function draftFrom(left: readonly string[] = []) {
  const last = left.at(-1)
  const held = left.filter(holdsDraft)
  const draft = held.at(-1) ?? last ?? `new:${crypto.randomUUID()}`
  return {
    draft,
    left: left.filter((key) => key !== draft && (key === last || held.includes(key))),
  }
}

/** The keys left behind, with that of a tab that leaves New chat now. */
const leaving = (pages: Pages, tab: PageTab) =>
  tab.draft === undefined ? pages.left : [...(pages.left ?? []).filter(holdsDraft), tab.draft]

const fresh = (was: readonly string[] = [SHARED]): Pages => {
  const { draft, left } = draftFrom(was)
  const tab = { id: newId([]), page: 'new-chat', draft }
  return { tabs: [tab], on: tab.id, left }
}

/** The window's tabs as they were left; after repeated crashes with a chat up, New chat in front
    of them instead (its tab stays: a press opens the chat again). */
export function loadPages(): Pages {
  const pages = savedPages()
  const next = shellBridge()?.crashedRepeatedly === true ? leaveChat(pages) : pages
  leftOut = next === pages ? null : chatOf(pageOn(pages))
  return next
}

/** New chat in front instead of the chat that is up, whose tab stays. With any other page up,
    the tabs as they are. */
export function leaveChat(pages: Pages): Pages {
  if (!chatOf(pageOn(pages))) return pages
  return pages.tabs.some((tab) => tab.page === 'new-chat')
    ? goTo(pages, 'new-chat')
    : openTab(pages, 'new-chat')
}

let leftOut: string | null = null
/** The chat that was up and that this window started without, because the app kept crashing. */
export const leftChatOut = () => leftOut

function savedPages(): Pages {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as {
      tabs?: unknown
      on?: unknown
      left?: unknown
    } | null
    const tabs: PageTab[] = []
    let on = ''
    const list = Array.isArray(saved?.tabs) ? saved.tabs : []
    list.forEach((each: unknown, at: number) => {
      const kept = (typeof each === 'string' ? { page: each } : (each ?? {})) as {
        page?: unknown
        panel?: unknown
        state?: unknown
        draft?: unknown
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
        ...(page === 'new-chat' && typeof kept.draft === 'string' ? { draft: kept.draft } : {}),
      }
      tabs.push(tab)
      if (at === saved?.on) on = tab.id
    })
    let left = (Array.isArray(saved?.left) ? saved.left : [SHARED])
      .filter((key) => typeof key === 'string')
      .filter((key) => !tabs.some((tab) => tab.draft === key) && holdsDraft(key))
    for (const tab of tabs) {
      if (tab.page !== 'new-chat' || tab.draft !== undefined) continue
      const given = draftFrom(left)
      tab.draft = given.draft
      left = given.left
    }
    if (tabs.length) return { tabs, on: on || tabs[0]!.id, left }
  } catch {}
  return fresh()
}

export function savePages(pages: Pages) {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        tabs: pages.tabs.map(({ page, panel, state, draft }) => ({ page, panel, state, draft })),
        on: pages.tabs.findIndex((tab) => tab.id === pages.on),
        left: pages.left?.length ? pages.left : undefined,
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
  const turning = pages.tabs.find((tab) => tab.id === id && tab.page !== page)
  if (!turning) return pages
  // Its state was its old kind's, and its draft New chat's.
  const { state, draft: _draft, ...rest } = turning
  const { draft, left } =
    page === 'new-chat' ? draftFrom(pages.left) : { left: leaving(pages, turning) }
  const turned: PageTab = {
    ...rest,
    page,
    ...(state && kindOf(page) === kindOf(turning.page) ? { state } : {}),
    ...(draft === undefined ? {} : { draft }),
  }
  return { ...pages, tabs: pages.tabs.map((tab) => (tab === turning ? turned : tab)), left }
}

export function openTab(pages: Pages, page: string, last = false, state?: TabState): Pages {
  const { draft, left } = page === 'new-chat' ? draftFrom(pages.left) : { left: pages.left }
  const tab: PageTab = {
    id: newId(pages.tabs),
    page,
    ...(state ? { state } : {}),
    ...(draft === undefined ? {} : { draft }),
  }
  const at = last ? pages.tabs.length : pages.tabs.findIndex((one) => one.id === pages.on) + 1
  const tabs = [...pages.tabs.slice(0, at), tab, ...pages.tabs.slice(at)]
  return { ...pages, tabs, on: tab.id, left }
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

/** The tab up with its page in view: a right panel that covered it gives it its place back. Where
    the window has no room for both (`cramped`) an open panel always covers it, and is put away. */
export function inView(pages: Pages, cramped = false): Pages {
  const panel = pages.tabs.find((tab) => tab.id === pages.on)?.panel
  if (!panel?.open || !(panel.wide || cramped)) return pages
  return withPanel(pages, pages.on, cramped ? { open: false, wide: false } : { wide: false })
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
  const tab = pages.tabs[at]!
  const left = leaving(pages, tab)
  const closed = [...(pages.closed ?? []).slice(1 - CLOSED_KEPT), { tab, at }]
  if (tabs.length === 0) return { ...fresh(left), closed }
  const on = pages.on === id ? (tabs[at] ?? tabs[at - 1])!.id : pages.on
  return { ...pages, tabs, on, left, closed }
}

/** How many closed tabs can be brought back. */
const CLOSED_KEPT = 20

/** The tab closed last, back where it stood and in front: its page, its panel, what the page kept.
    One there is nothing to bring back of is passed over: a chat that is gone (`gone`), a page that
    is open again, a New chat tab nothing was typed in. None left: the tabs as they are. */
export function reopenTab(pages: Pages, gone: (chat: string) => boolean): Pages {
  const closed = [...(pages.closed ?? [])]
  for (let one = closed.pop(); one; one = closed.pop()) {
    const { tab, at } = one
    const chat = chatOf(tab.page)
    if (chat && gone(chat)) continue
    const typed = tab.draft
    if (tab.page === 'new-chat') {
      if (typed === undefined || !holdsDraft(typed)) continue
      if (pages.tabs.some((other) => other.draft === typed)) continue
    } else if (!kindOf(tab.page)?.keeps && pages.tabs.some((other) => other.page === tab.page))
      continue
    const back = { ...tab, id: newId(pages.tabs) }
    return {
      ...pages,
      tabs: [...pages.tabs.slice(0, at), back, ...pages.tabs.slice(at)],
      on: back.id,
      left: pages.left?.filter((key) => key !== typed),
      closed,
    }
  }
  return pages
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
/** The same new tab, by the key most chat and editor apps use for a new chat. */
export const NEW_CHAT_KEYS = MAC ? '⌘N' : 'Ctrl N'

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
  const keys = useKeys()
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

  /** The tab whose chat is being renamed on it. */
  const [naming, setNaming] = useState<string | null>(null)
  const chatOn = (id: string) => {
    const chat = chatOf(pageOf(id) ?? '')
    return chat ? chats.find((one) => one.id === chat) : undefined
  }
  // The chat went, or the tab turned to another page.
  if (naming && !chatOn(naming)) setNaming(null)
  const rename = (id: string) => {
    if (chatOn(id)) setNaming(id)
  }

  /** The last tab stays: its close button goes, and no key or click closes it. */
  const only = ids.length === 1
  const close = (id: string) => {
    if (only) return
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
    // Ctrl+Shift+PageUp or PageDown, as in browsers and editors: the tab one place left or
    // right, the way a drag moves it.
    if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'PageUp' || e.key === 'PageDown')) {
      e.preventDefault()
      const to = at + (e.key === 'PageUp' ? -1 : 1)
      if (at < 0 || to < 0 || to >= ids.length) return
      const id = pages.on
      onMove(id, to)
      requestAnimationFrame(() => document.getElementById(`yl-mtab-${id}`)?.focus())
      return
    }
    if (e.key === 'F2') {
      e.preventDefault()
      return rename(pages.on)
    }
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
          const named = naming === id ? chatOn(id) : undefined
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
              data-only={only || undefined}
              data-naming={named ? '' : undefined}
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
                aria-keyshortcuts={`Control+Shift+PageUp Control+Shift+PageDown${chatOn(id) ? ' F2' : ''}`}
                tabIndex={on ? 0 : -1}
                onClick={() => onPick(id)}
                onDoubleClick={() => rename(id)}
              >
                <span key={look} className="yl-ptab__icon" data-fresh="">
                  {icon}
                </span>
                <span className="yl-ptab__label">
                  <SwapText text={label} room={LABEL_MAX} />
                </span>
                <Tip label={label} keys={keysFor(ids.indexOf(id))} />
              </button>
              {named && (
                <NameField
                  className="yl-ptab__field"
                  label="Chat name"
                  name={named.title}
                  onEnd={(name, { keys }) => {
                    setNaming(null)
                    if (name) renameChat(named.id, name)
                    if (keys) document.getElementById(`yl-mtab-${id}`)?.focus()
                  }}
                />
              )}
              {!only && (
                <button
                  className="yl-ptab__close"
                  tabIndex={-1}
                  aria-label={`Close ${label}`}
                  onClick={() => close(id)}
                >
                  <CloseIcon size={14} />
                </button>
              )}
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
      <button className="nd-top__icon yl-ptabs__add" aria-label="New tab" onClick={onNew}>
        <PlusIcon />
        <Tip label="New tab" keys={keys('newTab', NEW_TAB_KEYS)} />
      </button>
    </nav>
  )
}
