/**
 * The sidebar's projects and how chats are put away, answered from TasteCode's server: the
 * `places.*` messages and `engine.watch` (how the line to the server is doing).
 *
 * - The projects are the server's (`projects.list`, kept by the projects store), those with
 *   no chats too, by the names they have there; pinned ones first, as the classic sidebar
 *   lists them. A folder the server made for a chat with no project isn't one of them.
 *   Rename, pin and remove go to the server (`projects.rename/pin/remove`) and show at once.
 * - Put away (archived) is the server's "settled" lifecycle. Chats you archive are always
 *   put away; those the server settles by itself after days of quiet only once you've asked
 *   for that, which is the server's Inbox sidebar mode (`sidebar.settings`): the classic
 *   client's own sidebar keeps listing them otherwise, and so does this one.
 * - Put away until a time is its "snoozed" lifecycle: the server brings the chat back.
 */
import type { EngineState, Place, PlacesClientMessage } from '@yolren/contracts'
import type { ConnectionState, ResultOf } from '../core/dev'
import type { Connection, Emit, ProjectsStore, ServerProject, ServerSession } from '../core/types'

export type SidebarSettings = ResultOf<'sidebar.settings'>

/** What the classic client starts with until the server has said (its own default). */
const FIRST_SETTINGS: SidebarSettings = { mode: 'classic', autoSettleDays: 3 }
/** The most days the server takes. */
export const DAYS_MAX = 90
const NAME_MAX = 120

/** What the server turned down, said in the sidebar's foot. */
export const NOT_RENAMED = 'Couldn’t rename that project.'
export const NOT_PINNED_PROJECT = 'Couldn’t pin that project.'
export const NOT_UNPINNED_PROJECT = 'Couldn’t unpin that project.'
export const NOT_REMOVED = 'Couldn’t remove that project.'
export const NOT_SET = 'Couldn’t change when chats are archived.'

export type PlacesService = {
  handle(message: PlacesClientMessage): void
  /** Whether a chat is put away: listed under Archived. */
  archived(session: ServerSession): boolean
  /** Told when what `archived` says may have changed. */
  subscribe(listener: () => void): () => void
}

/** A chat the server settled: by you (always put away), or by itself (in Inbox mode only). */
export function isArchived(session: ServerSession, settings: SidebarSettings): boolean {
  const lifecycle = session.lifecycle
  if (lifecycle?.state !== 'settled') return false
  return lifecycle.reason === 'manual' || settings.mode === 'inbox'
}

/** Until when the server keeps a chat away (its "snoozed" lifecycle); undefined: it doesn't. */
export const snoozedUntil = ({ lifecycle }: ServerSession): number | undefined =>
  lifecycle?.state === 'snoozed' ? lifecycle.wakeAt : undefined

/** The days after which chats are put away by themselves; null: never. */
export const archiveAfter = (settings: SidebarSettings): number | null =>
  settings.mode === 'inbox' ? settings.autoSettleDays : null

/** The projects as the window lists them: pinned first, then the rest, each in the server's
    order; not the folders made for chats with no project. */
export function placesOf(projects: readonly ServerProject[]): Place[] {
  const own = projects.filter((project) => project.chat !== true)
  return [...own.filter((one) => one.pinned), ...own.filter((one) => !one.pinned)].map(
    (project) => ({
      path: project.path,
      name: project.name,
      pinned: project.pinned,
      created: project.createdAt,
      ...(project.missing ? { gone: true } : {}),
    }),
  )
}

export function createPlacesService(deps: {
  connection: Connection
  projects: ProjectsStore
  emit: Emit
}): PlacesService {
  const { connection, projects, emit } = deps
  const request = connection.request
  const listeners = new Set<() => void>()
  let settings = FIRST_SETTINGS
  /** The server has said its settings (an older one has none: nothing is offered). */
  let settingsKnown = false
  /** Changes of ours to them so far, and how many the server hasn't answered yet. */
  let changes = 0
  let asked = 0
  let watching = false
  let lastList = ''
  let stateWatched = false
  let missing: 'other-app' | 'gone' | undefined
  let lastState: EngineState | undefined

  const notice = (text: string) => emit({ type: 'engine.notice', text })

  /* ---------- Settings ---------- */

  function apply(next: SidebarSettings) {
    const was = settings
    const first = !settingsKnown
    settings = next
    settingsKnown = true
    if (watching && (first || archiveAfter(next) !== archiveAfter(was)))
      emit({ type: 'places.settings', archiveAfter: archiveAfter(next) })
    // What `archived` says depends on the mode.
    if (next.mode !== was.mode) for (const listener of listeners) listener()
  }

  function readSettings() {
    const at = changes
    request('sidebar.settings', {})
      .then((next) => {
        // A change of ours made since is newer than this answer.
        if (at === changes && asked === 0) apply(next)
      })
      .catch(() => {
        // An older server, or no connection: the reconnect reads it again.
      })
  }

  connection.on('sidebar.settings', (next) => {
    if (asked === 0) apply(next)
  })
  connection.onResync(readSettings)
  readSettings()

  function setArchiveAfter(days: number | null) {
    const before = settings
    const change: Partial<SidebarSettings> =
      days === null
        ? { mode: 'classic' }
        : {
            mode: 'inbox',
            autoSettleDays: Math.min(DAYS_MAX, Math.max(1, Math.round(days))),
          }
    changes++
    asked++
    apply({ ...settings, ...change })
    request('sidebar.updateSettings', change)
      .then((next) => {
        asked--
        if (asked === 0) apply(next)
      })
      .catch(() => {
        asked--
        apply(before)
        notice(NOT_SET)
        if (asked === 0) readSettings()
      })
  }

  /* ---------- Projects ---------- */

  function tellPlaces() {
    if (!watching || !projects.known) return
    const places = placesOf(projects.projects())
    const said = JSON.stringify(places)
    if (said === lastList) return
    lastList = said
    emit({ type: 'places.list', places })
  }

  // A project's list changes with every chat's: only a change to the projects is told.
  projects.subscribe(tellPlaces)

  const projectOf = (path: string) => projects.projects().find((one) => one.path === path)

  /** Folders being added, so one opened twice quickly is asked for once. */
  const adding = new Set<string>()

  function add(path: string) {
    if (!path || adding.has(path) || projectOf(path)) return
    adding.add(path)
    request('projects.add', { path })
      .then(() => projects.refresh())
      .catch(() => {
        // Gone from disk, say: it stays a folder of this window's only.
      })
      .finally(() => adding.delete(path))
  }

  function rename(path: string, name: string) {
    const project = projectOf(path)
    const next = String(name).replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
    if (!project || !next || next === project.name) return
    const before = project.name
    projects.patchProject(path, { name: next })
    request('projects.rename', { path, name: next }).catch(() => {
      projects.patchProject(path, { name: before })
      notice(NOT_RENAMED)
      void projects.refresh()
    })
  }

  function pin(path: string, pinned: boolean) {
    const project = projectOf(path)
    if (!project || project.pinned === pinned) return
    projects.patchProject(path, { pinned })
    request('projects.pin', { path, pinned }).catch(() => {
      projects.patchProject(path, { pinned: !pinned })
      notice(pinned ? NOT_PINNED_PROJECT : NOT_UNPINNED_PROJECT)
      void projects.refresh()
    })
  }

  function remove(path: string) {
    if (!projectOf(path)) return
    projects.removeProject(path)
    request('projects.remove', { path })
      .then(() => projects.refresh())
      .catch(() => {
        projects.removeProject(path, true)
        notice(NOT_REMOVED)
        void projects.refresh()
      })
  }

  /* ---------- The line to the server ---------- */

  const stateOf = (state: ConnectionState): EngineState => missing ?? state

  function tellState() {
    if (!stateWatched) return
    const state = stateOf(connection.state)
    if (state === lastState) return
    lastState = state
    emit({ type: 'engine.state', state })
  }

  connection.onState(tellState)
  connection.transport.onMissingServer?.((reason) => {
    missing = reason
    tellState()
  })

  /* ---------- What the window asks ---------- */

  function handle(message: PlacesClientMessage) {
    switch (message.type) {
      case 'places.watch':
        watching = true
        lastList = ''
        if (settingsKnown) emit({ type: 'places.settings', archiveAfter: archiveAfter(settings) })
        // Known already: told now; else once the list is read.
        return tellPlaces()
      case 'places.add':
        return add(String(message.path))
      case 'places.rename':
        return rename(String(message.path), message.name)
      case 'places.pin':
        return pin(String(message.path), message.pinned === true)
      case 'places.remove':
        return remove(String(message.path))
      case 'places.archiveAfter': {
        const days = message.days
        if (days !== null && (typeof days !== 'number' || !Number.isFinite(days) || days < 1))
          return
        return setArchiveAfter(days)
      }
      case 'engine.watch':
        stateWatched = true
        lastState = undefined
        return tellState()
    }
  }

  return {
    handle,
    archived: (session) => isArchived(session, settings),
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
