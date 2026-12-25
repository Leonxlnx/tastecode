/**
 * The server's projects and their chats, kept current: `projects.list` read at the start,
 * again when the server says the list changed (`projects.changed`: a chat started, renamed
 * or deleted, by any client), and after a reconnect. The server has no list of chats of its
 * own: they come inside their projects. When the change names its chats and the list held is
 * the revision before it, those chats are applied instead of reading the whole list.
 *
 * Changes of ours (a chat's name, pin or lifecycle; a project's name, pin or removal) show
 * at once, over the list, until a list read after them says the same: one already on its
 * way when the change was made doesn't take it back.
 */
import type { DataOf } from '@harness/contracts'
import { applyProjectSessionsChanges } from './project-list-changes'
import type { Connection, ProjectsStore, ServerProject, ServerSession, SessionEntry } from './types'

/** The server says "changed" once per change; several come together when a chat starts. */
const CHANGED_MS = 150

/** Whether a value the server says is the one a change of ours set: a chat's lifecycle is
    an object, the same when its fields are. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const left = Object.entries(a)
  return (
    left.length === Object.keys(b).length &&
    left.every(([key, value]) => (b as Record<string, unknown>)[key] === value)
  )
}

const DEFAULT_LIFECYCLE = { state: 'active' as const, keepActive: false }

/** Normalizes fields the server omits from `projects.list` when equal to their defaults. */
function normalizeSessionField<K extends keyof ServerSession>(
  key: K,
  value: ServerSession[K],
): unknown {
  if (key === 'unread' || key === 'pinned' || key === 'stopped') return value === true
  if (key === 'status') return value ?? 'idle'
  if (key === 'lifecycle') {
    if (!value) return DEFAULT_LIFECYCLE
    const lifecycle = value as NonNullable<ServerSession['lifecycle']>
    if (lifecycle.state === 'active' && !lifecycle.keepActive && lifecycle.wokeAt === undefined) {
      return DEFAULT_LIFECYCLE
    }
    return lifecycle
  }
  return value
}

function normalizeProjectField<K extends keyof ProjectChange>(
  key: K,
  value: ProjectChange[K],
): unknown {
  if (key === 'pinned') return value === true
  return value
}

type ProjectChange = Partial<Pick<ServerProject, 'name' | 'pinned'>>
type FieldBaseline = { value: unknown; lastActiveAt?: number }

export function createProjectsStore(connection: Connection): ProjectsStore {
  const listeners = new Set<() => void>()
  let known = false
  /** The server's list as last read. */
  let read: ServerProject[] = []
  /** The same with our changes over it: what everyone sees. */
  let shown: readonly ServerProject[] = []
  let byId = new Map<string, SessionEntry>()
  const patches = new Map<string, Partial<ServerSession>>()
  /** The server's normalized value (and activity time) when each local patch key was set, so a
      newer server state that skipped an intermediate value still supersedes the local patch. */
  const patchBases = new Map<string, Partial<Record<keyof ServerSession, FieldBaseline>>>()
  const removed = new Set<string>()
  const projectPatches = new Map<string, ProjectChange>()
  const removedProjects = new Set<string>()
  let reading: Promise<void> | undefined
  /** Asked for while a read was under way: that read may be from before the change. */
  let again = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** The revision of `read` when the server named one: a change at the next one applies to it. */
  let revision: number | undefined
  /** Changes heard while a read was on its way, applied after it from its revision on. */
  let heard: DataOf<'projects.changed'>[] = []
  /** How many of the server's lists and changes have come; `shownHeard`: how many of them the
      list shown has taken in. A list is never older than something heard before it. */
  let heardCount = 0
  let readHeard = 0
  let shownHeard = 0
  /** Per chat, the count (as `heardCount`) at which its record in `read` last came: a list
      read, or a change that named it. A change about another chat leaves it as it was. */
  const arrived = new Map<string, number>()

  function rawSession(threadId: string): ServerSession | undefined {
    for (const project of read)
      for (const session of project.sessions) if (session.id === threadId) return session
    return undefined
  }

  /** Applies a change to `read`; false when it doesn't fit, and the list must be read. */
  function apply(change: DataOf<'projects.changed'>): boolean {
    if (change.revision === undefined || revision === undefined) return false
    // Heard before a reply that already has it.
    if (change.revision <= revision) return true
    if (change.sessions === undefined || change.revision !== revision + 1) return false
    const next = applyProjectSessionsChanges(read, change.sessions)
    if (!next) return false
    read = next
    revision = change.revision
    for (const named of change.sessions) {
      for (const session of named.update ?? []) arrived.set(session.id, heardCount)
      for (const { session } of named.insert ?? []) arrived.set(session.id, heardCount)
      for (const id of named.remove ?? []) arrived.delete(id)
    }
    // Settle on every revision so an intermediate confirmation in a burst (e.g. read -> working,
    // or unpin -> remote pin) retires the local patch before the next revision overwrites `read`.
    settle()
    return true
  }

  function settle() {
    // A change of ours the server now says too (or has moved past) is done with; one it doesn't
    // have yet stays.
    const here = new Set<string>()
    for (const project of read)
      for (const session of project.sessions) {
        here.add(session.id)
        const patch = patches.get(session.id)
        if (!patch) continue
        const bases = patchBases.get(session.id)
        for (const key of Object.keys(patch) as (keyof ServerSession)[]) {
          const serverValue = normalizeSessionField(key, session[key])
          const patchValue = normalizeSessionField(key, patch[key])
          const base = bases?.[key]
          const matched = same(serverValue, patchValue)
          const superseded =
            base !== undefined &&
            (!same(serverValue, base.value) ||
              ((key === 'unread' || key === 'status') &&
                base.lastActiveAt !== undefined &&
                session.lastActiveAt !== undefined &&
                session.lastActiveAt > base.lastActiveAt))
          if (matched || superseded) {
            delete patch[key]
            if (bases) delete bases[key]
          }
        }
        if (Object.keys(patch).length === 0) {
          patches.delete(session.id)
          patchBases.delete(session.id)
        }
      }
    for (const id of patches.keys())
      if (!here.has(id)) {
        patches.delete(id)
        patchBases.delete(id)
      }
    for (const id of removed) if (!here.has(id)) removed.delete(id)
    const paths = new Set(read.map((project) => project.path))
    for (const project of read) {
      const patch = projectPatches.get(project.path)
      if (!patch) continue
      for (const key of Object.keys(patch) as (keyof ProjectChange)[])
        if (same(normalizeProjectField(key, project[key]), normalizeProjectField(key, patch[key])))
          delete patch[key]
      if (Object.keys(patch).length === 0) projectPatches.delete(project.path)
    }
    for (const path of removedProjects) if (!paths.has(path)) removedProjects.delete(path)
  }

  function build() {
    const index = new Map<string, SessionEntry>()
    shown = read.flatMap((listed) => {
      if (removedProjects.has(listed.path)) return []
      const own = projectPatches.get(listed.path)
      const project = own ? { ...listed, ...own } : listed
      let sessions = project.sessions
      if (sessions.some((session) => patches.has(session.id) || removed.has(session.id)))
        sessions = sessions.flatMap((session) => {
          if (removed.has(session.id)) return []
          const patch = patches.get(session.id)
          return [patch ? { ...session, ...patch } : session]
        })
      const next = sessions === project.sessions ? project : { ...project, sessions }
      for (const session of next.sessions) index.set(session.id, { session, project: next })
      return [next]
    })
    byId = index
    shownHeard = readHeard
    for (const listener of listeners) listener()
  }

  function refresh(): Promise<void> {
    if (reading) {
      again = true
      return reading
    }
    reading = connection
      .request('projects.list', {})
      .then((list) => {
        known = true
        read = list.projects
        readHeard = ++heardCount
        arrived.clear()
        for (const project of read)
          for (const session of project.sessions) arrived.set(session.id, readHeard)
        revision = list.revision
        settle()
        const missed = heard
        heard = []
        // Heard before this reply: already in it, or the next ones after it.
        if (!missed.every(apply)) again = true
        settle()
        build()
      })
      .catch(() => {
        // Not read (the connection went): the reconnect reads it again.
        revision = undefined
        heard = []
      })
      .finally(() => {
        reading = undefined
        if (again) {
          again = false
          void refresh()
        }
      })
    return reading
  }

  connection.on('projects.changed', (change) => {
    heardCount += 1
    if (reading) {
      heard.push(change)
      return
    }
    if (apply(change)) {
      readHeard = heardCount
      // Shown on the same beat a read was: a burst of changes rebuilds the list once.
      clearTimeout(timer)
      timer = setTimeout(() => {
        settle()
        build()
      }, CHANGED_MS)
      return
    }
    revision = undefined
    clearTimeout(timer)
    timer = setTimeout(() => void refresh(), CHANGED_MS)
  })
  // Settled, snoozed or woken, by any client: the list says the same, without a read.
  connection.on('thread.lifecycle', ({ threadId, lifecycle, unread, lastActiveAt }) => {
    let found = false
    /** The chat's row as the change left it: one that came back may be new and first. */
    const changed = (session: ServerSession): ServerSession => ({
      ...session,
      lifecycle,
      ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
      ...(unread === undefined ? {} : { unread }),
      // Its status says the same of a chat at rest.
      ...(unread !== undefined && (!session.status || /^(idle|ready)$/.test(session.status))
        ? { status: unread ? ('ready' as const) : ('idle' as const) }
        : {}),
    })
    read = read.map((project) => {
      if (!project.sessions.some((session) => session.id === threadId)) return project
      found = true
      return {
        ...project,
        sessions: project.sessions.map((session) =>
          session.id === threadId ? changed(session) : session,
        ),
      }
    })
    if (!found) return
    settle()
    // The server's word on it is newer than one of ours: a chat put away wakes up when a
    // message is sent to it, say.
    const patch = patches.get(threadId)
    if (patch) {
      delete patch.lifecycle
      const bases = patchBases.get(threadId)
      if (bases) delete bases.lifecycle
      if (Object.keys(patch).length === 0) {
        patches.delete(threadId)
        patchBases.delete(threadId)
      }
    }
    build()
  })
  connection.onResync(() => {
    // Changes were missed: the list held is no revision's any more.
    revision = undefined
    heard = []
    void refresh()
  })
  void refresh()

  return {
    get known() {
      return known
    },
    projects: () => shown,
    session: (threadId) => byId.get(threadId),
    heard: () => heardCount,
    shownHeard: () => shownHeard,
    arrived: (threadId) => arrived.get(threadId),
    refresh,
    patch(threadId, change) {
      const current = rawSession(threadId)
      if (current) {
        const bases = patchBases.get(threadId) ?? {}
        for (const key of Object.keys(change) as (keyof ServerSession)[]) {
          bases[key] = {
            value: normalizeSessionField(key, current[key]),
            ...(current.lastActiveAt !== undefined ? { lastActiveAt: current.lastActiveAt } : {}),
          }
        }
        patchBases.set(threadId, bases)
      }
      patches.set(threadId, { ...patches.get(threadId), ...change })
      build()
    },
    remove(threadId, back = false) {
      if (back) removed.delete(threadId)
      else {
        removed.add(threadId)
        patches.delete(threadId)
        patchBases.delete(threadId)
      }
      build()
    },
    unpatch(threadId, key) {
      const patch = patches.get(threadId)
      if (!patch || !(key in patch)) return
      delete patch[key]
      const bases = patchBases.get(threadId)
      if (bases) delete bases[key]
      if (Object.keys(patch).length === 0) {
        patches.delete(threadId)
        patchBases.delete(threadId)
      }
      build()
    },
    patchProject(path, change) {
      projectPatches.set(path, { ...projectPatches.get(path), ...change })
      build()
    },
    removeProject(path, back = false) {
      if (back) removedProjects.delete(path)
      else {
        removedProjects.add(path)
        projectPatches.delete(path)
      }
      build()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
