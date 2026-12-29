/** The window's rows of the Mac's menu bar (windowMenus.ts): what the window does itself comes
    from it (NewDesign), what the app keeps elsewhere is read here. It draws nothing. */
import { useEffect, useState } from 'react'
import type { ChatSummary, ProjectScript } from '@yolren/contracts'
import { panelKeyRows, windowKeyGroups } from '../../appKeys'
import { openLink } from '../../chat/store'
import { HELP_LINKS } from '../../help'
import { shownOf } from '../../pageKinds'
import { chatOf, type Pages } from '../../PageTabs'
import { panelTools, toolOfTab, type PaneId, type PanelState } from '../../RightPanel'
import { askSettings } from '../../settingsAsk'
import { usageAvailable } from '../../settings/Usage'
import { updates, useUpdate } from '../../signals'
import { setThemeChoice, useThemeChoice } from '../../theme'
import { canZoomIn, canZoomOut, useZoom, zoomBy, zoomReset } from '../../zoom'
import { useScripts } from '../../panel/scripts'
import { revealEntry } from '../../host'
import { allProjects, useWorkspace } from '../../workspace'
import { useEditors } from '../editors/editors'
import { openFeedback, useCanSendFeedback } from '../feedback/feedback'
import { useKeys } from '../shortcuts/keys'
import { waitingOf } from '../waiting/items'
import { hasMenuBar, useMenuBar } from './bar'
import { windowMenus, type WindowActs } from './windowMenus'

/** The editors and a project's scripts are looked for once the window has started. */
const LATER_MS = 2_500
const FINDS = new Set<string>(['browser', 'files'])

/** The key for Find, at what has the focus; whether something answered it. */
const pressFind = () =>
  !(document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'f',
      code: 'KeyF',
      metaKey: true,
      bubbles: true,
      cancelable: true,
      composed: true,
      // An item of a menu, not a key that was pressed (appKeys.ts).
      detail: 1,
    }),
  )

/** A chat answers it from almost anywhere; a Browser only from its own bar, a file from its text. */
const FIND_FROM =
  '.yl-page[data-on] .yl-pane input, .yl-panel .yl-pane input, .yl-panel .cm-content'

function find() {
  if (pressFind()) return
  for (const place of document.querySelectorAll<HTMLElement>(FIND_FROM)) {
    if (place.closest('[inert]') || !place.checkVisibility({ visibilityProperty: true })) continue
    place.focus({ preventScroll: true })
    return void pressFind()
  }
}

const helpLink = (label: (typeof HELP_LINKS)[number]['label']) =>
  openLink(HELP_LINKS.find((link) => link.label === label)!.url)

export function MenuBar(props: Parameters<typeof Rows>[0]) {
  return hasMenuBar() ? <Rows {...props} /> : null
}

function Rows({
  pages,
  chats,
  railOpen,
  settingsOpen,
  panel,
  folder,
  act,
}: {
  pages: Pages
  chats: ChatSummary[]
  railOpen: boolean
  settingsOpen: boolean
  panel: PanelState
  /** The folder in view: the shown chat's, or New chat's project. */
  folder: string | null
  act: Omit<
    WindowActs,
    | 'tool'
    | 'look'
    | 'zoom'
    | 'settings'
    | 'update'
    | 'help'
    | 'feedback'
    | 'find'
    | 'showFolder'
    | 'runScript'
  > & {
    tool: (id: PaneId) => void
    runScript: (script: ProjectScript) => void
    settings: () => void
  }
}) {
  const [later, setLater] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setLater(true), LATER_MS)
    return () => window.clearTimeout(timer)
  }, [])
  const keys = useKeys()
  const update = useUpdate()
  const feedback = useCanSendFeedback()
  const look = useThemeChoice()
  const { level } = useZoom()
  const [editor] = useEditors(later)
  const scripts = useScripts(folder, later)
  const { opened } = useWorkspace()

  useMenuBar('window', () => {
    const shown = pages.tabs.find((tab) => tab.id === pages.on)
    const page = shown?.page ?? ''
    // One that was deleted has a page, with nothing to write in or look through.
    const chat = chats.find((one) => one.id === chatOf(page))?.id ?? null
    const tool = panel.pane ? toolOfTab(panel.pane) : null
    const rows = [
      ...windowKeyGroups(keys.choices).flatMap((group) => group.rows),
      ...panelKeyRows(keys.choices),
    ]
    return windowMenus(
      {
        keyOf: (id) => rows.find((row) => row.id === id)?.keys || undefined,
        update,
        tabs: pages.tabs.map((tab) => ({
          id: tab.id,
          label: shownOf(tab.page, tab.state, chats)?.label ?? '',
          on: tab.id === pages.on,
        })),
        railOpen,
        panel: { open: panel.open, wide: panel.wide, tool },
        tools: panelTools(),
        chat,
        chats,
        box: chat !== null || page === 'new-chat',
        findable:
          chat !== null || page === 'browser' || (panel.open && tool !== null && FINDS.has(tool)),
        waiting: waitingOf(chats).length,
        projects: allProjects(opened),
        folder,
        editor: editor?.name,
        scripts,
        look,
        zoom: { level, in: canZoomIn(level), out: canZoomOut(level) },
        usage: usageAvailable,
        feedback,
        closable: settingsOpen || pages.tabs.length > 1 || (panel.open && panel.pane !== null),
      },
      {
        ...act,
        tool: (id) => act.tool(id as PaneId),
        find,
        look: setThemeChoice,
        zoom: (by) => (by === 0 ? zoomReset() : zoomBy(by)),
        settings: (section) => (section ? askSettings(section) : act.settings()),
        showFolder: () => folder && revealEntry(folder),
        runScript: (run) => {
          const script = scripts.find((one) => one.run === run)
          if (script) act.runScript(script)
        },
        update: () => {
          askSettings('about')
          const at = update?.status
          if (at === 'idle' || at === 'current' || at === 'error') void updates.check()
        },
        help: (link) => helpLink(link === 'docs' ? 'Documentation' : 'What’s new'),
        feedback: () => openFeedback('account_menu'),
      },
    )
  })
  return null
}
