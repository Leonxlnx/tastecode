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
import type { Chord } from './appKeys'
import { RecoverPart } from './Recover'
import { ChoiceMenu } from './ChoiceMenu'
import { usePanelAsks } from './features/links/open'
import { useKeys, type Press } from './features/shortcuts/keys'
import { readChanges } from './host'
import { MoreTabs } from './MoreTabs'
import { early } from './pages/ahead'
import {
  BrowserIcon,
  ChangesIcon,
  FilesIcon,
  ForkIcon,
  InfoIcon,
  PlusIcon,
  SideChatIcon,
  SimulatorIcon,
  TasksIcon,
  TerminalIcon,
} from './icons'
import { browserHolds, useAgentBrowserPanel, type BrowserHolds } from './panel/AgentBrowser'
import { paneKey } from './panel/leave'
import { serverDevices, useDevicesPanel } from './panel/server-devices'
import { useLinger } from './linger'
import { reducedMotion } from './pages/motion'
import { CloseIcon } from './pages/NavIcons'
import { useFolder } from './panel/parts'
import { SideChatPane } from './panel/SideChat'
import { useRunningWork } from './features/work/store'
import { useTabDrag, useTabStrip } from './tabs'
import { Tip } from './Tip'
import './styles/panel.css'

const TerminalPane = early(() =>
  import('./panel/Terminal').then((m) => ({ default: m.TerminalPane })),
)
const BrowserPane = early(() => import('./panel/Browser').then((m) => ({ default: m.BrowserPane })))
const ChangesPane = early(() => import('./panel/Changes').then((m) => ({ default: m.ChangesPane })))
const FilesPane = early(() => import('./panel/Files').then((m) => ({ default: m.FilesPane })))
const InfoPane = early(() => import('./panel/Info').then((m) => ({ default: m.InfoPane })))
const SimulatorPane = lazy(() =>
  import('./panel/Simulator').then((m) => ({ default: m.SimulatorPane })),
)
const DevicesPane = lazy(() => import('./panel/Devices').then((m) => ({ default: m.DevicesPane })))
const TasksPane = early(() => import('./panel/Tasks').then((m) => ({ default: m.TasksPane })))
const RunsPane = lazy(() => import('./panel/Runs').then((m) => ({ default: m.RunsPane })))

const MAC = navigator.userAgent.includes('Mac')

/** What every tool is given: whether it's the one up in an open panel, a way to close its
    own tab (the side chat's pop out), one to open another tool by its id (Info's
    Review changes), and which tab of the panel it is. */
export type PaneProps = {
  active: boolean
  /** The chat of the tab it stands beside; null for a tab with none. */
  chat?: string | null
  /** The person brought it up here (its tool, its tab, the panel). False: it came along with the
      tab it stands beside, whose page has the typing. */
  chosen?: boolean
  close?: () => void
  open?: (tool: string) => void
  /** By it the Browser says what it has (panel/AgentBrowser.ts), and a tab is asked before it
      closes (panel/leave.ts). */
  place?: string
}

type Keys = { key: string; shift?: boolean } | { code: string; fallback: string }

type Tool = {
  id: string
  label: string
  tab?: string
  icon: ComponentType<{ size?: number }>
  pane: ComponentType<PaneProps>
  keys: Keys
  many?: boolean
}

/** In the order a person reaches for them while an agent works: what it changed, its
    terminal, its page, its files; then the chat's side tools; the Simulator last. This is the
    order of the tool list, the + menu and the command menu; open tabs keep the person's own
    order (each window tab's `panel.tabs`, dragged). */
const PANES = [
  {
    id: 'changes',
    label: 'Changes',
    icon: ChangesIcon,
    pane: ChangesPane,
    keys: { key: 'd', shift: true },
  },
  {
    id: 'terminal',
    label: 'Terminal',
    icon: TerminalIcon,
    pane: TerminalPane,
    keys: { key: 'j' },
    many: true,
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
    id: 'chat',
    label: 'Side chat',
    icon: SideChatIcon,
    pane: SideChatPane,
    keys: { code: 'BracketLeft', fallback: '[' },
    many: true,
  },
  {
    id: 'tasks',
    label: 'Agents and tasks',
    tab: 'Tasks',
    icon: TasksIcon,
    pane: TasksPane,
    keys: { key: 't', shift: true },
  },
  {
    id: 'runs',
    label: 'Parallel runs',
    tab: 'Runs',
    icon: ForkIcon,
    pane: RunsPane,
    keys: { key: 'u', shift: true },
  },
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
] as const satisfies readonly Tool[]

export type PaneId = (typeof PANES)[number]['id']

/** The tools on this machine: the iOS Simulator only on a Mac; elsewhere the server's devices. */
const TOOLS: readonly Tool[] = PANES.filter(
  (tool) => MAC || serverDevices || tool.id !== 'simulator',
)
const toolOf = (id: PaneId) => TOOLS.find((tool) => tool.id === id)!
const isTool = (id: unknown): id is PaneId => TOOLS.some((tool) => tool.id === id)

export type TabId = PaneId | `${PaneId}:${number}`

export const toolOfTab = (tab: TabId) => tab.split(':')[0] as PaneId

const numberOf = (tab: TabId) => Number(tab.split(':')[1] ?? 1)

export function isTab(id: unknown): id is TabId {
  if (typeof id !== 'string') return false
  const [tool, n, extra] = id.split(':')
  if (!isTool(tool) || extra !== undefined) return false
  return n === undefined || (!!toolOf(tool).many && /^[1-9]\d*$/.test(n) && n !== '1')
}

function tabLabel(tab: TabId, short = true) {
  const tool = toolOf(toolOfTab(tab))
  const name = short ? (tool.tab ?? tool.label) : tool.label
  return numberOf(tab) > 1 ? `${name} ${numberOf(tab)}` : name
}

export function tabForTool(tabs: TabId[], tool: PaneId, another: boolean): TabId {
  const have = tabs.find((tab) => toolOfTab(tab) === tool)
  if (have && !(another && toolOf(tool).many)) return have
  for (let n = 1; ; n++) {
    const tab = (n === 1 ? tool : `${tool}:${n}`) as TabId
    if (!tabs.includes(tab)) return tab
  }
}

const browsersOf = (tabs: TabId[]) => tabs.filter((tab) => toolOfTab(tab) === 'browser')

/**
 * The Browser an agent's command is for: the one with its page (the one up first). A command
 * that opens a page also takes an empty Browser, or a new one; never one the user has a page in.
 */
export function agentTab(
  tabs: TabId[],
  pane: TabId | null,
  opens: boolean,
  holds: (tab: TabId) => BrowserHolds,
): TabId | null {
  const all = browsersOf(tabs)
  const browsers = pane && all.includes(pane) ? [pane, ...all] : all
  const own = browsers.find((tab) => holds(tab) === 'agent')
  if (own || !opens) return own ?? null
  return (
    browsers.find((tab) => holds(tab) === 'nothing') ?? tabForTool(tabs, 'browser', all.length > 0)
  )
}

/** The Browser a chat's link opens in: the first one, but not the one the agent has. */
export const linkTab = (tabs: TabId[], holds: (tab: TabId) => BrowserHolds): TabId =>
  browsersOf(tabs).find((tab) => holds(tab) !== 'agent') ?? tabForTool(tabs, 'browser', true)

let layout: { get(code: string): string | undefined } | null = null
const layoutListeners = new Set<() => void>()
void (navigator as Navigator & { keyboard?: { getLayoutMap(): Promise<typeof layout> } }).keyboard
  ?.getLayoutMap()
  .then((map) => {
    layout = map
    for (const listener of layoutListeners) listener()
  })
  .catch(() => {})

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

function keysLabel(keys: Keys) {
  const shift = 'shift' in keys && keys.shift
  return MAC ? `${shift ? '⇧' : ''}⌘${keyOf(keys)}` : `Ctrl ${shift ? 'Shift ' : ''}${keyOf(keys)}`
}

export const panelTools = () =>
  TOOLS.map((tool) => ({
    id: tool.id as PaneId,
    label: tool.label,
    icon: tool.icon,
    keys: keysLabel(tool.keys),
    chord: chordOf(tool.keys),
  }))

/** The key press `paneForKey` answers to, for appKeys.ts. */
function chordOf(keys: Keys): Chord {
  return 'code' in keys
    ? { mod: 'primary', code: keys.code }
    : { mod: 'primary', key: keys.key, shift: 'shift' in keys && keys.shift === true }
}

function keysAria(keys: Keys) {
  const shift = 'shift' in keys && keys.shift ? 'Shift+' : ''
  return `${shift}${MAC ? 'Meta' : 'Control'}+${keyOf(keys)}`
}

export function paneForKey(e: Press): PaneId | null {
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

export type PanelState = {
  open: boolean
  tabs: TabId[]
  pane: TabId | null
  wide: boolean
} & PanelWidths

/** How wide the panel is, and how wide with a page in it where that was dragged. */
export type PanelWidths = { width: number; browser?: number }

const PANEL_KEY = 'yolren.panel'
export const PANEL_WIDTH = { min: 320, start: 440, browser: 640, max: 900 } as const

/** A page needs more room than a list does: with the Browser up the panel is wider by itself. */
export const paneWidth = ({ width, browser }: PanelWidths, pane: TabId | null | undefined) =>
  pane && toolOfTab(pane) === 'browser' ? (browser ?? Math.max(width, PANEL_WIDTH.browser)) : width

const widthOf = (saved: unknown) =>
  typeof saved === 'number'
    ? Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, saved))
    : undefined

/** Subagents had a tab of their own, which Tasks has taken in. */
const tabNow = (tab: unknown) => (tab === 'helpers' ? 'tasks' : tab)

/** The tabs something was saved with, as far as there are such tabs, and the one that was up. */
export function savedTabs(saved: { tabs?: unknown; pane?: unknown }): {
  tabs: TabId[]
  pane: TabId | null
} {
  const tabs = Array.isArray(saved.tabs) ? [...new Set(saved.tabs.map(tabNow).filter(isTab))] : []
  const pane = tabNow(saved.pane)
  return { tabs, pane: isTab(pane) && tabs.includes(pane) ? pane : (tabs[0] ?? null) }
}

export function loadPanel(): PanelState {
  try {
    const saved = JSON.parse(localStorage.getItem(PANEL_KEY) ?? 'null') as Partial<PanelState>
    if (saved && typeof saved === 'object') {
      const { tabs, pane } = savedTabs(saved)
      const browser = widthOf(saved.browser)
      return {
        open: saved.open === true,
        tabs,
        pane,
        width: widthOf(saved.width) ?? PANEL_WIDTH.start,
        ...(browser === undefined ? {} : { browser }),
        wide: saved.open === true && saved.wide === true,
      }
    }
  } catch {}
  return { open: false, tabs: [], pane: null, width: PANEL_WIDTH.start, wide: false }
}

export function savePanel(state: PanelState) {
  try {
    localStorage.setItem(PANEL_KEY, JSON.stringify(state))
  } catch {}
}

type News = { added: number; removed: number } | null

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
        <span className="yl-plus">+{news.added.toLocaleString('en-US')}</span>
        <span className="yl-minus">−{news.removed.toLocaleString('en-US')}</span>
      </span>
    )
  }
  if (id === 'tasks') return <RunningNote />
  return null
}

function RunningNote() {
  const running = useRunningWork()
  return running > 0 ? <span className="yl-news">{running} running</span> : null
}

/** Whether the person brought up what is up beside a tab, rather than it coming along with the
    tab: with a chat that is opened, switched to in the sidebar, or as the app starts. */
export function useChosen(owner: string, up: TabId | null, chat?: string | null): boolean {
  const [was, setWas] = useState({ owner, up, chat, chosen: false })
  if (was.owner === owner && was.up === up && was.chat === chat) return was.chosen
  const chosen = was.owner === owner && was.chat === chat && up !== null
  setWas({ owner, up, chat, chosen })
  return chosen
}

const ENTER_AT = 60
const ENTER_STEP = 18
const ENTER_MS = 240
const ENTER_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const LEAVE_MS = 140
const SHUT_MS = 240
/** How long a closed tab's tool stays drawn while it fades (--dur-page-out). */
const GONE_MS = 120
const NONE: string[] = []
/** `shown`: open, or still sliding shut (the tools stay drawn until it's gone). */
export function RightPanel({
  ref,
  owner,
  chat,
  held,
  open,
  shown,
  tabs,
  pane,
  onPane,
  onOpen,
  onPick = onOpen,
  onClose,
  onMove,
}: {
  ref: Ref<HTMLElement>
  owner: string
  /** The chat of the tab in front, if it shows one. */
  chat?: string | null
  held: { owner: string; tabs: TabId[] }[]
  open: boolean
  shown: boolean
  tabs: TabId[]
  pane: TabId | null
  onPane: (tab: TabId) => void
  /** `tab`: which one of the tool's tabs, when it isn't the first. */
  onOpen: (tool: PaneId, another?: boolean, tab?: TabId) => void
  /** One the person picked here: its field takes the typing. */
  onPick?: (tool: PaneId, another?: boolean) => void
  onClose: (tab: TabId) => void
  onMove: (tab: TabId, to: number) => void
}) {
  useKeyboardLabels()
  const keys = useKeys()
  const holds = (tab: TabId) => browserHolds(paneKey(owner, tab))
  useAgentBrowserPanel((opens) => {
    const tab = agentTab(tabs, pane, opens, holds)
    if (!tab) return null
    onOpen('browser', false, tab)
    return paneKey(owner, tab)
  })
  usePanelAsks((tool) => onOpen(tool, false, tool === 'browser' ? linkTab(tabs, holds) : undefined))
  useDevicesPanel(onOpen)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const { list, mark, card, drawn: drawnTabs, folded } = useTabStrip(tabs, pane, undefined, owner)
  const drag = useTabDrag(list, mark, card, tabs, (id, to) => onMove(id as TabId, to))
  const news = useNews(open && (tabs.length === 0 || !!menu))

  const live = new Set(held.flatMap((one) => one.tabs.map((id) => paneKey(one.owner, id))))
  const [visited, setVisited] = useState<string[]>(() =>
    open && pane ? [paneKey(owner, pane)] : [],
  )
  const kept = visited.filter((key) => live.has(key))
  if (shown && pane && !kept.includes(paneKey(owner, pane))) kept.push(paneKey(owner, pane))
  if (kept.length !== visited.length || kept.some((key, i) => key !== visited[i])) setVisited(kept)

  const panes = useLinger(kept, String, GONE_MS)
  const strip = useLinger(tabs.length > 0 ? ['strip'] : NONE, String, GONE_MS)[0]
  // Only what was seen leaves: a chat whose panel was shut has none to show here.
  const launcher = useLinger(shown && tabs.length === 0 ? ['launcher'] : NONE, String, GONE_MS)[0]

  const chosen = useChosen(owner, open ? pane : null, chat)

  const wasOpen = useRef(open)
  const wasOwner = useRef(owner)
  const entrance = useRef<Animation[]>([])
  useLayoutEffect(() => {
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
    const tabsIn = [...(list.current?.querySelectorAll<HTMLElement>('.yl-ptab') ?? [])]
      .sort((a, b) => Number(a.style.order) - Number(b.style.order))
      .map((tab) => [...tab.querySelectorAll<HTMLElement>('.yl-ptab__icon, .yl-ptab__label')])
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
            rows.includes(el) ? 6 : 8,
          ),
        ),
        ...[...tabsIn, ...plusIn].flatMap((els, i) =>
          els.map((el) => rise(el, ENTER_AT + i * ENTER_STEP, 5, ENTER_MS - 60)),
        ),
      ]
    } else {
      const leaving = all.map((el) =>
        el.animate([{ opacity: 1 }, { opacity: 0, translate: '0 4px' }], {
          duration: LEAVE_MS,
          easing: 'ease-in',
          fill: 'forwards',
        }),
      )
      entrance.current = leaving
      window.setTimeout(() => {
        if (entrance.current !== leaving) return
        for (const one of leaving) one.cancel()
        entrance.current = []
      }, SHUT_MS + 60)
    }
  }, [open])

  const close = (id: TabId) => {
    const focused = document.activeElement?.id === `yl-ptab-${id}`
    const at = tabs.indexOf(id)
    const rest = tabs.filter((one) => one !== id)
    const next = pane === id ? (rest[at] ?? rest[at - 1]) : pane
    onClose(id)
    if (focused && next)
      requestAnimationFrame(() => {
        // Still there: it asks first.
        if (!document.getElementById(`yl-ptab-${id}`))
          document.getElementById(`yl-ptab-${next}`)?.focus()
      })
  }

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
    requestAnimationFrame(() => document.getElementById(`yl-ptab-${next}`)?.focus())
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
          {strip && (
            <div className="yl-ptabs" data-gone={strip.gone || undefined} inert={strip.gone}>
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
                {drawnTabs.map(({ id, gone, place }) => {
                  const tool = toolOf(toolOfTab(id))
                  const Icon = tool.icon
                  const on = id === pane && !gone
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
                        id={`yl-ptab-${id}`}
                        className="yl-ptab__main"
                        role="tab"
                        aria-selected={on}
                        aria-controls={`yl-pane-${id}`}
                        aria-keyshortcuts={keys.aria(`tool:${tool.id}`, keysAria(tool.keys))}
                        tabIndex={on ? 0 : -1}
                        onClick={() => onPane(id)}
                      >
                        <span className="yl-ptab__icon">
                          <Icon />
                        </span>
                        <span className="yl-ptab__label">{tabLabel(id)}</span>
                        <Tip
                          label={tabLabel(id, false)}
                          keys={keys(`tool:${tool.id}`, keysLabel(tool.keys))}
                        />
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
              <MoreTabs
                tabs={folded.map((id) => {
                  const Icon = toolOf(toolOfTab(id)).icon
                  return { id, label: tabLabel(id), icon: <Icon /> }
                })}
                onPick={(id) => onPane(id as TabId)}
              />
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
            {launcher && <Launcher news={news} onOpen={onPick} gone={launcher.gone} />}
            {panes.map(({ key, gone }) => {
              const [who, tab] = key.split(' ') as [string, TabId]
              const Pane = toolOf(toolOfTab(tab)).pane
              const mine = who === owner
              const on = mine && tab === pane && !gone
              return (
                <section
                  key={key}
                  id={mine && !gone ? `yl-pane-${tab}` : undefined}
                  className="yl-pane"
                  role="tabpanel"
                  aria-label={tabLabel(tab, false)}
                  data-on={on || undefined}
                  data-gone={gone || undefined}
                  inert={!on}
                >
                  <RecoverPart>
                    <Suspense fallback={null}>
                      <Pane
                        active={open && on}
                        chosen={chosen}
                        {...(mine && chat !== undefined ? { chat } : {})}
                        close={() => onClose(tab)}
                        open={(tool) => {
                          if (isTool(tool)) onOpen(tool)
                        }}
                        place={key}
                      />
                    </Suspense>
                  </RecoverPart>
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
          width={MAC ? 288 : 328}
          iconMid={14}
          choices={TOOLS.map((tool) => {
            const Icon = tool.icon
            return {
              id: tool.id,
              label: tool.label,
              icon: <Icon />,
              note: <NewsNote id={tool.id as PaneId} news={news} />,
              end: keys(`tool:${tool.id}`, keysLabel(tool.keys)),
            }
          })}
          value=""
          onPick={(id) => onPick(id as PaneId, true)}
          onClose={(returnFocus) => {
            setMenu(null)
            if (returnFocus) plus.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </>
  )
}

function Launcher({
  news,
  onOpen,
  gone,
}: {
  news: News
  onOpen: (pane: PaneId) => void
  /** A tool is up: it fades under it. */
  gone: boolean
}) {
  const keys = useKeys()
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
    <div className="yl-launch" data-gone={gone || undefined} inert={gone}>
      <div className="yl-launch__list" aria-label="Open a tool" role="group" onKeyDown={onKey}>
        {TOOLS.map((tool) => {
          const Icon = tool.icon
          return (
            <button
              key={tool.id}
              className="yl-launch__row"
              aria-keyshortcuts={keys.aria(`tool:${tool.id}`, keysAria(tool.keys))}
              onClick={() => onOpen(tool.id as PaneId)}
            >
              <span className="yl-launch__icon">
                <Icon />
              </span>
              <span className="yl-launch__label">{tool.label}</span>
              <NewsNote id={tool.id as PaneId} news={news} />
              <kbd className="yl-launch__keys">{keys(`tool:${tool.id}`, keysLabel(tool.keys))}</kbd>
            </button>
          )
        })}
      </div>
    </div>
  )
}
