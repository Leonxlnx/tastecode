/**
 * The right panel: a second card beside the dashboard. Opened with nothing in it, it lists
 * its tools (the launcher): iOS Simulator, Changes, Browser, Files, Terminal, Side chat and
 * Background tasks, each with its news (Changes' line counts, how many tasks run) and its
 * shortcut. Picking one opens it as a tab in the top row over the card, the tab you're on
 * white and joined to the card by curves at its feet; a + after the tabs opens another tool
 * from a menu of the same list. Browser, Files, Terminal, Side chat and the Simulator can
 * be open in several tabs at once (the + opens another: "Browser 2"), each its own; the
 * others have one tab, which the + goes to. Under the pointer a tab's icon turns into a cross that
 * closes it (a middle click, or Delete on a focused tab, too); with the last one closed
 * the launcher is back. Each tool's shortcut opens it, or shuts the panel when it's the
 * one up. Nothing here moves but the panel's own slide: switching is at once.
 *
 * Changes, Files and Terminal follow the chat box's project (workspace.ts). A tool is
 * mounted the first time its tab is up and kept until its tab closes, so a terminal or a
 * page stays as you left it.
 *
 * NewDesign.tsx owns whether it's open, its tabs, the one up and its width (it slides the
 * card in with the same frame loop as the sidebar). Styles: panel.css.
 */
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type KeyboardEvent,
  type Ref,
} from 'react'
import { ChoiceMenu } from './ChoiceMenu'
import { HelpersIcon } from './features/subagents/icons'
import { readChanges } from './host'
import {
  BrowserIcon,
  ChangesIcon,
  FilesIcon,
  InfoIcon,
  PlusIcon,
  SideChatIcon,
  SimulatorIcon,
  TasksIcon,
  TerminalIcon,
} from './icons'
import { useAgentBrowserPanel } from './panel/AgentBrowser'
import { serverDevices, useDevicesPanel } from './panel/server-devices'
import { reducedMotion } from './pages/motion'
import { CloseIcon } from './pages/NavIcons'
import { useFolder } from './panel/parts'
import { SideChatPane } from './panel/SideChat'
import { runningCount, useTasks } from './tasks'
import { useTabDrag, useTabStrip } from './tabs'
import { Tip } from './Tip'
import './styles/panel.css'

// Each tool loads the first time it's opened, so the window starts on the shell and the
// chat alone (xterm and CodeMirror, in the terminal and Files, most of all). The side chat
// is in the first chunk anyway: the shell hears its window hand it back.
const TerminalPane = lazy(() =>
  import('./panel/Terminal').then((m) => ({ default: m.TerminalPane })),
)
const BrowserPane = lazy(() => import('./panel/Browser').then((m) => ({ default: m.BrowserPane })))
const ChangesPane = lazy(() => import('./panel/Changes').then((m) => ({ default: m.ChangesPane })))
const FilesPane = lazy(() => import('./panel/Files').then((m) => ({ default: m.FilesPane })))
const InfoPane = lazy(() => import('./panel/Info').then((m) => ({ default: m.InfoPane })))
const SimulatorPane = lazy(() =>
  import('./panel/Simulator').then((m) => ({ default: m.SimulatorPane })),
)
const DevicesPane = lazy(() => import('./panel/Devices').then((m) => ({ default: m.DevicesPane })))
const TasksPane = lazy(() => import('./panel/Tasks').then((m) => ({ default: m.TasksPane })))
const HelpersPane = lazy(() => import('./panel/Agents').then((m) => ({ default: m.HelpersPane })))

const MAC = navigator.userAgent.includes('Mac')

/** What every tool is given: whether it's the one up in an open panel, a way to close its
    own tab (the side chat's pop out), and one to open another tool by its id (Info's
    Review changes). */
export type PaneProps = { active: boolean; close?: () => void; open?: (tool: string) => void }

/** A tool's shortcut, with ⌘ (Ctrl elsewhere): a letter, or a key by its place (`code`). */
type Keys = { key: string; shift?: boolean } | { code: string; fallback: string }

type Tool = {
  id: string
  label: string
  /** Shorter, for its tab. */
  tab?: string
  icon: ComponentType<{ size?: number }>
  pane: ComponentType<PaneProps>
  keys: Keys
  /** Can be open in several tabs at once. */
  many?: boolean
}

export const PANES = [
  {
    id: 'info',
    label: 'Chat info',
    tab: 'Info',
    icon: InfoIcon,
    pane: InfoPane,
    keys: { key: 'i' },
  },
  {
    id: 'simulator',
    label: serverDevices ? 'Simulator' : 'iOS Simulator',
    tab: 'Simulator',
    icon: SimulatorIcon,
    pane: serverDevices ? DevicesPane : SimulatorPane,
    keys: { key: 'm', shift: true },
    many: true,
  },
  {
    id: 'changes',
    label: 'Changes',
    icon: ChangesIcon,
    pane: ChangesPane,
    keys: { key: 'd', shift: true },
  },
  {
    id: 'browser',
    label: 'Browser',
    icon: BrowserIcon,
    pane: BrowserPane,
    keys: { key: 'b', shift: true },
    many: true,
  },
  {
    id: 'files',
    label: 'Files',
    icon: FilesIcon,
    pane: FilesPane,
    keys: { key: 'f', shift: true },
    many: true,
  },
  {
    id: 'terminal',
    label: 'Terminal',
    icon: TerminalIcon,
    pane: TerminalPane,
    keys: { key: 'j' },
    many: true,
  },
  // The key right of P, whatever it's labelled ([ on a US keyboard, Ü on a German one).
  {
    id: 'chat',
    label: 'Side chat',
    icon: SideChatIcon,
    pane: SideChatPane,
    keys: { code: 'BracketLeft', fallback: '[' },
    many: true,
  },
  {
    id: 'tasks',
    label: 'Background tasks',
    tab: 'Tasks',
    icon: TasksIcon,
    pane: TasksPane,
    keys: { key: 't', shift: true },
  },
  {
    id: 'helpers',
    label: 'Helpers',
    icon: HelpersIcon,
    pane: HelpersPane,
    keys: { key: 'h', shift: true },
  },
] as const satisfies readonly Tool[]

export type PaneId = (typeof PANES)[number]['id']

/** The tools on this machine: the iOS Simulator only on a Mac; elsewhere the server's devices. */
const TOOLS: readonly Tool[] = PANES.filter(
  (tool) => MAC || serverDevices || tool.id !== 'simulator',
)
const toolOf = (id: PaneId) => TOOLS.find((tool) => tool.id === id)!
const isTool = (id: unknown): id is PaneId => TOOLS.some((tool) => tool.id === id)

/* ---------- Tabs: a tool, and which of its kind ---------- */

/** An open tab: its tool's id for the first, then `browser:2`, `browser:3`, … */
export type TabId = PaneId | `${PaneId}:${number}`

/** The tool a tab is of. */
export const toolOfTab = (tab: TabId) => tab.split(':')[0] as PaneId

/** Which of its kind a tab is: 1 for the plain id. */
const numberOf = (tab: TabId) => Number(tab.split(':')[1] ?? 1)

export function isTab(id: unknown): id is TabId {
  if (typeof id !== 'string') return false
  const [tool, n, extra] = id.split(':')
  if (!isTool(tool) || extra !== undefined) return false
  return n === undefined || (!!toolOf(tool).many && /^[1-9]\d*$/.test(n) && n !== '1')
}

/** A tab's name: the tool's, numbered from its second ("Browser 2"). */
function tabLabel(tab: TabId, short = true) {
  const tool = toolOf(toolOfTab(tab))
  const name = short ? (tool.tab ?? tool.label) : tool.label
  return numberOf(tab) > 1 ? `${name} ${numberOf(tab)}` : name
}

/**
 * The tab opening a tool lands on: a new one (the first free number) when `another` is
 * asked for and the tool takes several, or when it has none; else its first.
 */
export function tabForTool(tabs: TabId[], tool: PaneId, another: boolean): TabId {
  const have = tabs.find((tab) => toolOfTab(tab) === tool)
  if (have && !(another && toolOf(tool).many)) return have
  for (let n = 1; ; n++) {
    const tab = (n === 1 ? tool : `${tool}:${n}`) as TabId
    if (!tabs.includes(tab)) return tab
  }
}

/* ---------- Shortcuts ---------- */

// The keyboard's own labels, for keys named by their place (Chromium's keyboard map).
let layout: { get(code: string): string | undefined } | null = null
const layoutListeners = new Set<() => void>()
void (navigator as Navigator & { keyboard?: { getLayoutMap(): Promise<typeof layout> } }).keyboard
  ?.getLayoutMap()
  .then((map) => {
    layout = map
    for (const listener of layoutListeners) listener()
  })
  .catch(() => {})

/** Draws again once the keyboard's labels are in. */
function useKeyboardLabels() {
  useSyncExternalStore(
    (listener) => {
      layoutListeners.add(listener)
      return () => layoutListeners.delete(listener)
    },
    () => layout,
  )
}

function keyOf(keys: Keys) {
  return ('code' in keys ? (layout?.get(keys.code) ?? keys.fallback) : keys.key).toUpperCase()
}

/** A shortcut as the keyboard shows it: ⇧⌘D, or Ctrl Shift D. */
function keysLabel(keys: Keys) {
  const shift = 'shift' in keys && keys.shift
  return MAC ? `${shift ? '⇧' : ''}⌘${keyOf(keys)}` : `Ctrl ${shift ? 'Shift ' : ''}${keyOf(keys)}`
}

/** The tools as search lists them: each one's name, icon and shortcut. */
export const panelTools = () =>
  TOOLS.map((tool) => ({
    id: tool.id as PaneId,
    label: tool.label,
    icon: tool.icon,
    keys: keysLabel(tool.keys),
  }))

function keysAria(keys: Keys) {
  const shift = 'shift' in keys && keys.shift ? 'Shift+' : ''
  return `${shift}${MAC ? 'Meta' : 'Control'}+${keyOf(keys)}`
}

/** The tool a key press is the shortcut of, if it is one. Letters go by what the key
    types; the key right of P by its place, since its letter differs between layouts. */
export function paneForKey(e: globalThis.KeyboardEvent): PaneId | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null
  for (const tool of TOOLS) {
    const keys = tool.keys
    if ('code' in keys) {
      if (e.code === keys.code && !e.shiftKey) return tool.id as PaneId
    } else if (e.key.toLowerCase() === keys.key && e.shiftKey === !!keys.shift) {
      return tool.id as PaneId
    }
  }
  return null
}

/* ---------- What's kept: open or not, the tabs, the one up, the width ---------- */

/** `wide`: the chat card hidden, the panel filling the window (NewDesign.tsx: setWide). */
export type PanelState = {
  open: boolean
  tabs: TabId[]
  pane: TabId | null
  width: number
  wide: boolean
}

const PANEL_KEY = 'yolren.panel'
export const PANEL_WIDTH = { min: 320, start: 440, max: 900 } as const

export function loadPanel(): PanelState {
  try {
    const saved = JSON.parse(localStorage.getItem(PANEL_KEY) ?? 'null') as Partial<PanelState>
    if (saved && typeof saved === 'object') {
      const tabs = Array.isArray(saved.tabs) ? [...new Set(saved.tabs.filter(isTab))] : []
      return {
        open: saved.open === true,
        tabs,
        pane: saved.pane && tabs.includes(saved.pane) ? saved.pane : (tabs[0] ?? null),
        width:
          typeof saved.width === 'number'
            ? Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, saved.width))
            : PANEL_WIDTH.start,
        wide: saved.open === true && saved.wide === true,
      }
    }
  } catch {
    // Unreadable: start fresh.
  }
  return { open: false, tabs: [], pane: null, width: PANEL_WIDTH.start, wide: false }
}

export function savePanel(state: PanelState) {
  try {
    localStorage.setItem(PANEL_KEY, JSON.stringify(state))
  } catch {
    // Not kept: it lasts until the app closes.
  }
}

/* ---------- News: what the launcher and the + menu say beside a tool ---------- */

type News = { added: number; removed: number } | null

/** Changes' line counts in the project, read when `watch` turns on. */
function useNews(watch: boolean): News {
  const folder = useFolder()
  const [changes, setChanges] = useState<{ path: string; added: number; removed: number }>()
  useEffect(() => {
    const path = folder.path
    if (!watch || !path) return
    let alive = true
    void readChanges(path).then((found) => {
      if (!alive || !found.repo) return
      let added = 0
      let removed = 0
      for (const file of found.files) {
        added += file.added
        removed += file.removed
      }
      setChanges({ path, added, removed })
    })
    return () => {
      alive = false
    }
  }, [watch, folder.path])
  return changes && changes.path === folder.path ? changes : null
}

function NewsNote({ id, news }: { id: PaneId; news: News }) {
  if (id === 'changes' && news && (news.added || news.removed)) {
    return (
      <span className="yl-news">
        <span className="yl-plus">+{news.added.toLocaleString()}</span>
        <span className="yl-minus">−{news.removed.toLocaleString()}</span>
      </span>
    )
  }
  if (id === 'tasks') return <RunningNote />
  return null
}

/** How many tasks run (listening to them only while it's drawn). */
function RunningNote() {
  const running = runningCount(useTasks())
  return running > 0 ? <span className="yl-news">{running} running</span> : null
}

/* ---------- The panel ---------- */

/** Opening: what's in the card rises in once the card is on its way, the launcher's rows
    and the tabs a step apart; shutting, it fades first. */
const ENTER_AT = 110
const ENTER_STEP = 28
const ENTER_MS = 420
const ENTER_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const LEAVE_MS = 140
/** `shown`: open, or still sliding shut (the tools stay drawn until it's gone). */
export function RightPanel({
  ref,
  owner,
  held,
  open,
  shown,
  tabs,
  pane,
  onPane,
  onOpen,
  onClose,
  onMove,
}: {
  /** The panel's column (NewDesign.tsx measures it to slide it). */
  ref: Ref<HTMLElement>
  /** Whose panel this is: the card's tab that's up (each has a panel of its own). */
  owner: string
  /** Every card tab's tools: those of the tabs not up stay as they were, out of sight. */
  held: { owner: string; tabs: TabId[] }[]
  open: boolean
  shown: boolean
  tabs: TabId[]
  pane: TabId | null
  /** Puts an open tab up. */
  onPane: (tab: TabId) => void
  /** Opens a tool and puts its tab up: `another`, a new tab of it if it takes several. */
  onOpen: (tool: PaneId, another?: boolean) => void
  onClose: (tab: TabId) => void
  /** A tab dragged to another place among them. */
  onMove: (tab: TabId, to: number) => void
}) {
  useKeyboardLabels()
  useAgentBrowserPanel(onOpen)
  useDevicesPanel(onOpen)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const plus = useRef<HTMLButtonElement>(null)
  // The strip: its refs, and the tabs as drawn (those just closed still folding away).
  const {
    list,
    mark,
    card,
    drawn: drawnTabs,
  } = useTabStrip(tabs, pane, 'yl-ptab-', undefined, owner)
  const drag = useTabDrag(list, mark, card, tabs, (id, to) => onMove(id as TabId, to))
  const news = useNews(open && (tabs.length === 0 || !!menu))

  // Tools are mounted the first time they're up, and kept until their tab closes (or the
  // card's tab they're in does), by `<card tab> <tool tab>`.
  const keyOf = (who: string, id: TabId) => `${who} ${id}`
  const live = new Set(held.flatMap((one) => one.tabs.map((id) => keyOf(one.owner, id))))
  const [visited, setVisited] = useState<string[]>(() => (open && pane ? [keyOf(owner, pane)] : []))
  const kept = visited.filter((key) => live.has(key))
  if (shown && pane && !kept.includes(keyOf(owner, pane))) kept.push(keyOf(owner, pane))
  if (kept.length !== visited.length || kept.some((key, i) => key !== visited[i])) setVisited(kept)

  // Opening, what's in the card rises in a beat behind it, and the tabs one after another;
  // shutting, it fades as the card goes.
  const wasOpen = useRef(open)
  const wasOwner = useRef(owner)
  const entrance = useRef<Animation[]>([])
  useLayoutEffect(() => {
    // Another card tab came up: its panel is as it was left, at once.
    const switched = wasOwner.current !== owner
    wasOwner.current = owner
    if (wasOpen.current === open) return
    wasOpen.current = open
    if (switched) return
    for (const running of entrance.current) running.cancel()
    entrance.current = []
    const inside = card.current
    if (!inside || reducedMotion()) return
    const content = [
      ...inside.querySelectorAll<HTMLElement>(':scope > .yl-pane[data-on], .yl-launch__row'),
    ]
    // A tab's icon and name, not the tab: faded whole, a tab would be drawn as a layer of
    // its own, under the white tab.
    const tabsIn = [...(list.current?.querySelectorAll<HTMLElement>('.yl-ptab') ?? [])].map(
      (tab) => [...tab.querySelectorAll<HTMLElement>('.yl-ptab__icon, .yl-ptab__label')],
    )
    const plusIn = plus.current ? [[plus.current]] : []
    const all = [...content, ...tabsIn.flat(), ...plusIn.flat()]
    if (open) {
      const rise = (el: HTMLElement, delay: number, by: number, duration = ENTER_MS) =>
        el.animate(
          [
            { opacity: 0, translate: `0 ${by}px` },
            { opacity: 1, translate: '0 0' },
          ],
          { duration, delay, easing: ENTER_EASE, fill: 'backwards' },
        )
      const rows = content.filter((el) => el.classList.contains('yl-launch__row'))
      entrance.current = [
        ...content.map((el) =>
          rise(
            el,
            ENTER_AT + Math.max(0, rows.indexOf(el)) * ENTER_STEP,
            rows.includes(el) ? 8 : 12,
          ),
        ),
        ...[...tabsIn, ...plusIn].flatMap((els, i) =>
          els.map((el) => rise(el, ENTER_AT + i * ENTER_STEP, 5, ENTER_MS - 60)),
        ),
      ]
    } else {
      entrance.current = all.map((el) =>
        el.animate([{ opacity: 1 }, { opacity: 0, translate: '0 4px' }], {
          duration: LEAVE_MS,
          easing: 'ease-in',
          fill: 'forwards',
        }),
      )
    }
  }, [open])

  /** Closes a tab; if it had focus, focus goes to the tab that's up next. */
  const close = (id: TabId) => {
    const focused = document.activeElement?.id === `yl-ptab-${id}`
    const at = tabs.indexOf(id)
    const rest = tabs.filter((one) => one !== id)
    const next = pane === id ? (rest[at] ?? rest[at - 1]) : pane
    onClose(id)
    if (focused && next)
      requestAnimationFrame(() => document.getElementById(`yl-ptab-${next}`)?.focus())
  }

  /** ← → between the tabs, Home and End, Delete closes the one focused. */
  const onTabKey = (e: KeyboardEvent) => {
    if (!pane) return
    const at = tabs.indexOf(pane)
    let next: TabId | undefined
    if (e.key === 'ArrowRight') next = tabs[(at + 1) % tabs.length]
    else if (e.key === 'ArrowLeft') next = tabs[(at - 1 + tabs.length) % tabs.length]
    else if (e.key === 'Home') next = tabs[0]
    else if (e.key === 'End') next = tabs[tabs.length - 1]
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      close(pane)
      return
    }
    if (!next) return
    e.preventDefault()
    onPane(next)
    document.getElementById(`yl-ptab-${next}`)?.focus()
  }

  return (
    <>
      <aside
        ref={ref}
        className="yl-panel"
        aria-label="Right panel"
        inert={!open}
        data-shown={shown || undefined}
      >
        <div className="yl-panel__slide">
          {tabs.length > 0 && (
            <div className="yl-ptabs">
              <div
                ref={list}
                className="yl-ptabs__list"
                role="tablist"
                aria-label="Panel tools"
                onKeyDown={onTabKey}
                onClickCapture={drag.onClickCapture}
              >
                <span ref={mark} className="yl-on" aria-hidden>
                  <span className="yl-on__l" />
                  <span className="yl-on__m" />
                  <span className="yl-on__r" />
                </span>
                {drawnTabs.map(({ id, gone }) => {
                  const tool = toolOf(toolOfTab(id))
                  const Icon = tool.icon
                  const on = id === pane && !gone
                  if (gone)
                    return (
                      <div key={id} className="yl-ptab" data-tab={id} data-leaving="" inert>
                        <span className="yl-ptab__main">
                          <span className="yl-ptab__icon">
                            <Icon />
                          </span>
                          <span className="yl-ptab__label">{tabLabel(id)}</span>
                        </span>
                      </div>
                    )
                  return (
                    <div
                      key={id}
                      className="yl-ptab"
                      data-tab={id}
                      data-on={on || undefined}
                      onPointerDown={(e) => drag.onPointerDown(e, id)}
                      onMouseDown={(e) => {
                        // A middle click closes it (and mustn't start scrolling).
                        if (e.button === 1) e.preventDefault()
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1) close(id)
                      }}
                    >
                      <button
                        id={`yl-ptab-${id}`}
                        className="yl-ptab__main"
                        role="tab"
                        aria-selected={on}
                        aria-controls={`yl-pane-${id}`}
                        aria-keyshortcuts={keysAria(tool.keys)}
                        tabIndex={on ? 0 : -1}
                        onClick={() => onPane(id)}
                      >
                        <span className="yl-ptab__icon">
                          <Icon />
                        </span>
                        <span className="yl-ptab__label">{tabLabel(id)}</span>
                        <Tip label={tabLabel(id, false)} keys={keysLabel(tool.keys)} />
                      </button>
                      <button
                        className="yl-ptab__close"
                        tabIndex={-1}
                        aria-label={`Close ${tabLabel(id, false)}`}
                        onClick={() => close(id)}
                      >
                        <CloseIcon size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
              <button
                ref={plus}
                className="nd-top__icon yl-ptabs__add"
                aria-label="Open a tool"
                aria-haspopup="menu"
                aria-expanded={!!menu}
                onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
              >
                <PlusIcon />
                {!menu && <Tip label="Open a tool" />}
              </button>
            </div>
          )}
          <div ref={card} className="yl-panel__card">
            {tabs.length === 0 && <Launcher news={news} onOpen={onOpen} />}
            {kept.map((key) => {
              const [who, tab] = key.split(' ') as [string, TabId]
              const Pane = toolOf(toolOfTab(tab)).pane
              const mine = who === owner
              const on = mine && tab === pane
              return (
                <section
                  key={key}
                  id={mine ? `yl-pane-${tab}` : undefined}
                  className="yl-pane"
                  role="tabpanel"
                  aria-label={tabLabel(tab, false)}
                  data-on={on || undefined}
                  inert={!on}
                >
                  <Suspense fallback={null}>
                    <Pane
                      active={open && on}
                      close={() => onClose(tab)}
                      open={(tool) => {
                        if (isTool(tool)) onOpen(tool)
                      }}
                    />
                  </Suspense>
                </section>
              )
            })}
          </div>
        </div>
      </aside>
      {tabs.length > 0 && (
        <ChoiceMenu
          open={!!menu}
          fromKeys={menu?.fromKeys ?? false}
          anchor={plus}
          label="Open a tool"
          // Ctrl Shift T takes more room than ⇧⌘T.
          width={MAC ? 288 : 328}
          iconMid={14}
          choices={TOOLS.map((tool) => {
            const Icon = tool.icon
            return {
              id: tool.id,
              label: tool.label,
              icon: <Icon />,
              note: <NewsNote id={tool.id as PaneId} news={news} />,
              end: keysLabel(tool.keys),
            }
          })}
          value=""
          onPick={(id) => onOpen(id as PaneId, true)}
          onClose={(returnFocus) => {
            setMenu(null)
            if (returnFocus) plus.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </>
  )
}

/** The open panel with no tabs: its tools, a row each. ↑ ↓ move between them. */
function Launcher({ news, onOpen }: { news: News; onOpen: (pane: PaneId) => void }) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.yl-launch__row')]
    const at = rows.indexOf(document.activeElement as HTMLButtonElement)
    rows[
      at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length
    ]?.focus()
  }
  return (
    <div className="yl-launch">
      <div className="yl-launch__list" aria-label="Open a tool" role="group" onKeyDown={onKey}>
        {TOOLS.map((tool) => {
          const Icon = tool.icon
          return (
            <button
              key={tool.id}
              className="yl-launch__row"
              aria-keyshortcuts={keysAria(tool.keys)}
              onClick={() => onOpen(tool.id as PaneId)}
            >
              <span className="yl-launch__icon">
                <Icon />
              </span>
              <span className="yl-launch__label">{tool.label}</span>
              <NewsNote id={tool.id as PaneId} news={news} />
              <kbd className="yl-launch__keys">{keysLabel(tool.keys)}</kbd>
            </button>
          )
        })}
      </div>
    </div>
  )
}
