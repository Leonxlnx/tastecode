/** What the window itself has for the menu bar (bar.ts): everything but the chat that's up
    (chatRows.ts) and the chat box (BoxMenu.tsx). */
import type { ChatSummary } from '@yolren/contracts'
import { latestChats } from '../../chats'
import { shellBridge } from '../../shell'
import type { ThemeChoice } from '../../theme'
import type { UpdateState } from '../../updates'
import { short, titled, type Menus, type Row } from './bar'

export type WindowState = {
  /** The key a shortcut has now, as the app writes it; undefined when it has none. */
  keyOf: (id: string) => string | undefined
  update: UpdateState | undefined
  tabs: { id: string; label: string; on: boolean }[]
  railOpen: boolean
  panel: { open: boolean; wide: boolean; tool: string | null }
  tools: { id: string; label: string }[]
  /** The chat that's up, and the others lately used. */
  chat: string | null
  chats: readonly ChatSummary[]
  /** The page that's up has a chat box. */
  box: boolean
  /** It has something to look through. */
  findable: boolean
  waiting: number
  projects: { id: string; name: string }[]
  folder: string | null
  editor: string | undefined
  scripts: { name: string; run: string }[]
  look: ThemeChoice
  zoom: { level: number; in: boolean; out: boolean }
  usage: boolean
  feedback: boolean
  /** Closing the tab or a tool of the panel would do something. */
  closable: boolean
}

export type WindowActs = {
  newTab: (page?: 'browser' | 'terminal') => void
  newChatIn: (project: string) => void
  newProject: () => void
  openFolder: () => void
  openInEditor: () => void
  showFolder: () => void
  runScript: (run: string) => void
  close: () => void
  find: () => void
  index: () => void
  rail: () => void
  panel: () => void
  wide: () => void
  tool: (id: string) => void
  look: (choice: ThemeChoice) => void
  zoom: (by: 1 | -1 | 0) => void
  search: () => void
  page: (page: 'waiting' | 'pull-requests' | 'profile') => void
  chat: (id: string) => void
  tab: (id: string) => void
  step: (by: 1 | -1) => void
  write: () => void
  settings: (section?: SettingsPlace) => void
  update: () => void
  help: (link: 'docs' | 'news') => void
  feedback: () => void
}

type SettingsPlace =
  | 'shortcuts'
  | 'appearance'
  | 'usage'
  | 'schedules'
  | 'accounts'
  | 'agents'
  | 'models'
  | 'skills'
  | 'connections'

const TOOL_ICONS: Record<string, string> = {
  changes: 'plus.forwardslash.minus',
  terminal: 'apple.terminal',
  browser: 'safari',
  files: 'folder',
  chat: 'bubble.left.and.bubble.right',
  tasks: 'list.bullet.rectangle',
  runs: 'square.split.2x1',
  helpers: 'person.2',
  info: 'info.circle',
  simulator: 'iphone',
}

const CHATS_SHOWN = 10
const PROJECTS_SHOWN = 15
const TABS_SHOWN = 30
const SCRIPTS_SHOWN = 30

function updateRow(update: UpdateState | undefined, open: () => void): Row {
  const row = { id: 'update', icon: 'arrow.triangle.2.circlepath', run: open }
  if (update?.status === 'checking') return { ...row, label: 'Checking for Updates…', off: true }
  if (update?.status === 'downloading' || update?.status === 'preparing')
    return { ...row, label: update.version ? `Getting Version ${update.version}…` : 'Updating…' }
  if (update?.status === 'ready')
    return { ...row, label: update.version ? `Update to ${update.version}…` : 'Update Now…' }
  return { ...row, label: 'Check for Updates…' }
}

const chatIcon = (chat: ChatSummary) =>
  chat.state === 'waiting' || chat.waiting?.length
    ? 'exclamationmark.bubble'
    : chat.state === 'running'
      ? 'ellipsis.bubble'
      : 'bubble.left'

export function windowMenus(now: WindowState, act: WindowActs): Menus {
  const { keyOf } = now
  const { panel } = now
  const latest = latestChats(
    now.chats.filter((one) => !one.kind && !one.archived && one.snoozed === undefined),
  ).slice(0, CHATS_SHOWN)
  const projects = now.projects.slice(0, PROJECTS_SHOWN)
  const several = now.tabs.length > 1

  return {
    app: [
      ...(shellBridge()?.testBuild ? [] : [updateRow(now.update, act.update), 'line' as const]),
      {
        id: 'settings',
        label: 'Settings…',
        icon: 'gear',
        keys: keyOf('settings'),
        anywhere: true,
        run: () => act.settings(),
      },
      {
        id: 'shortcuts',
        label: 'Keyboard Shortcuts…',
        icon: 'keyboard',
        keys: keyOf('shortcuts'),
        run: () => act.settings('shortcuts'),
      },
    ],
    file: [
      {
        id: 'new-chat',
        label: 'New Chat',
        icon: 'square.and.pencil',
        keys: keyOf('newTab'),
        anywhere: true,
        run: () => act.newTab(),
      },
      {
        label: 'New Chat in',
        icon: 'folder.badge.plus',
        off: projects.length === 0,
        rows: [
          ...projects.map(({ id, name }): Row => ({
            id: `new-in:${id}`,
            label: name,
            icon: 'folder',
            run: () => act.newChatIn(id),
          })),
          'line',
          {
            id: 'new-in:',
            label: 'No Folder',
            icon: 'folder.badge.minus',
            run: () => act.newChatIn(''),
          },
        ],
      },
      {
        id: 'new-browser',
        label: 'New Browser Tab',
        icon: 'safari',
        run: () => act.newTab('browser'),
      },
      {
        id: 'new-terminal',
        label: 'New Terminal Tab',
        icon: 'apple.terminal',
        run: () => act.newTab('terminal'),
      },
      'line',
      { id: 'new-project', label: 'New Project…', icon: 'plus.app', run: act.newProject },
      { id: 'open-folder', label: 'Open Folder…', icon: 'folder', run: act.openFolder },
      'line',
      {
        id: 'editor',
        label: now.editor ? `Open in ${now.editor}` : 'Open in Code Editor',
        icon: 'chevron.left.forwardslash.chevron.right',
        keys: keyOf('editor'),
        off: !now.folder,
        run: act.openInEditor,
      },
      {
        id: 'show-folder',
        label: 'Show in Finder',
        icon: 'finder',
        off: !now.folder,
        run: act.showFolder,
      },
      {
        label: 'Run Script',
        icon: 'play',
        off: now.scripts.length === 0,
        rows: now.scripts.slice(0, SCRIPTS_SHOWN).map((one) => ({
          id: `script:${one.run}`,
          label: one.name,
          run: () => act.runScript(one.run),
        })),
      },
      'line',
      {
        id: 'close-tab',
        label: 'Close Tab',
        icon: 'xmark',
        keys: keyOf('closeTab'),
        off: !now.closable,
        run: act.close,
      },
    ],
    edit: [
      {
        id: 'find',
        label: 'Find…',
        icon: 'magnifyingglass',
        keys: '⌘F',
        off: !now.findable,
        run: act.find,
      },
      {
        id: 'index',
        label: 'Go to Message…',
        icon: 'text.line.first.and.arrowtriangle.forward',
        off: !now.chat,
        run: act.index,
      },
    ],
    view: [
      {
        id: 'sidebar',
        label: now.railOpen ? 'Hide Sidebar' : 'Show Sidebar',
        icon: 'sidebar.left',
        keys: keyOf('sidebar'),
        run: act.rail,
      },
      {
        id: 'panel',
        label: panel.open ? 'Hide Right Panel' : 'Show Right Panel',
        icon: 'sidebar.right',
        keys: keyOf('panel'),
        run: act.panel,
      },
      {
        id: 'wide',
        label: panel.open && panel.wide ? 'Show Chat Beside Panel' : 'Hide Chat Behind Panel',
        icon: 'arrow.up.left.and.arrow.down.right',
        keys: keyOf('wide'),
        off: !panel.open,
        run: act.wide,
      },
      'line',
      { title: 'Right Panel' },
      ...now.tools.map((tool): Row => ({
        id: `tool:${tool.id}`,
        label: titled(tool.label),
        icon: TOOL_ICONS[tool.id],
        keys: keyOf(`tool:${tool.id}`),
        on: panel.open && panel.tool === tool.id,
        run: () => act.tool(tool.id),
      })),
      'line',
      {
        label: 'Appearance',
        icon: 'circle.lefthalf.filled',
        rows: [
          ...(
            [
              ['system', 'Match System'],
              ['light', 'Light'],
              ['dark', 'Dark'],
            ] as const
          ).map(([id, label]): Row => ({
            id: `look:${id}`,
            label,
            on: now.look === id,
            run: () => act.look(id),
          })),
          'line',
          {
            id: 'themes',
            label: 'Themes…',
            icon: 'paintpalette',
            run: () => act.settings('appearance'),
          },
        ],
      },
      {
        id: 'zoom:0',
        label: 'Actual Size',
        icon: '1.magnifyingglass',
        keys: '⌘0',
        off: Math.abs(now.zoom.level - 1) < 0.001,
        run: () => act.zoom(0),
      },
      {
        id: 'zoom:in',
        label: 'Zoom In',
        icon: 'plus.magnifyingglass',
        keys: '⌘+',
        off: !now.zoom.in,
        run: () => act.zoom(1),
      },
      {
        id: 'zoom:out',
        label: 'Zoom Out',
        icon: 'minus.magnifyingglass',
        keys: '⌘-',
        off: !now.zoom.out,
        run: () => act.zoom(-1),
      },
    ],
    go: [
      {
        id: 'search',
        label: 'Search…',
        icon: 'magnifyingglass',
        keys: keyOf('search'),
        anywhere: true,
        run: act.search,
      },
      'line',
      {
        id: 'waiting',
        label: now.waiting ? `Waiting for You (${now.waiting})` : 'Waiting for You',
        icon: 'hand.raised',
        keys: keyOf('waiting'),
        off: now.waiting === 0,
        run: () => act.page('waiting'),
      },
      {
        id: 'pull-requests',
        label: 'Pull Requests',
        icon: 'arrow.triangle.pull',
        run: () => act.page('pull-requests'),
      },
      {
        id: 'schedules',
        label: 'Schedules',
        icon: 'calendar.badge.clock',
        run: () => act.settings('schedules'),
      },
      ...(now.usage
        ? [
            {
              id: 'usage',
              label: 'Usage',
              icon: 'chart.bar',
              run: () => act.settings('usage'),
            },
          ]
        : []),
      {
        id: 'profile',
        label: 'Profile',
        icon: 'person.crop.circle',
        run: () => act.page('profile'),
      },
      ...(latest.length
        ? [
            'line' as const,
            { title: 'Recent Chats' },
            ...latest.map((one): Row => ({
              id: `chat:${one.id}`,
              label: short(one.title || 'New chat', 48),
              icon: chatIcon(one),
              on: one.id === now.chat,
              run: () => act.chat(one.id),
            })),
          ]
        : []),
    ],
    chat: [
      {
        id: 'write',
        label: 'Write a Message',
        icon: 'character.cursor.ibeam',
        off: !now.box,
        run: act.write,
      },
    ],
    agent: [
      {
        id: 'accounts',
        label: 'Accounts…',
        icon: 'person.2',
        run: () => act.settings('accounts'),
      },
      { id: 'agents', label: 'Agents…', icon: 'terminal', run: () => act.settings('agents') },
      { id: 'models', label: 'Models…', icon: 'cpu', run: () => act.settings('models') },
      {
        id: 'skills',
        label: 'Skills…',
        icon: 'wand.and.stars',
        run: () => act.settings('skills'),
      },
      {
        id: 'connections',
        label: 'Connections…',
        icon: 'powerplug',
        run: () => act.settings('connections'),
      },
    ],
    window: [
      {
        id: 'tab:previous',
        label: 'Show Previous Tab',
        icon: 'chevron.left',
        keys: keyOf('previousTab'),
        off: !several,
        run: () => act.step(-1),
      },
      {
        id: 'tab:next',
        label: 'Show Next Tab',
        icon: 'chevron.right',
        keys: keyOf('nextTab'),
        off: !several,
        run: () => act.step(1),
      },
      'line',
      { title: 'Tabs' },
      ...now.tabs.slice(0, TABS_SHOWN).map((tab, at): Row => ({
        id: `tab:${tab.id}`,
        label: short(tab.label || 'New chat', 48),
        keys: at < 9 ? `⌘${at + 1}` : undefined,
        on: tab.on,
        run: () => act.tab(tab.id),
      })),
    ],
    help: [
      { id: 'docs', label: 'Documentation', icon: 'book', run: () => act.help('docs') },
      { id: 'news', label: 'What’s New', icon: 'sparkles', run: () => act.help('news') },
      ...(now.feedback
        ? [{ id: 'feedback', label: 'Send Feedback…', icon: 'envelope', run: act.feedback }]
        : []),
    ],
  }
}
