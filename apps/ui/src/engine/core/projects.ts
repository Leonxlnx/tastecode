/**
 * The server's projects and their chats, kept current: `projects.list` read at the start,
 * again when the server says the list changed (`projects.changed`: a chat started, renamed
 * or deleted, by any client), and after a reconnect. The server has no list of chats of its
 * own: they come inside their projects.
 */
import type { Connection, ProjectsStore, ServerProject, ServerSession, SessionEntry } from './types'

/** The server says "changed" once per change; several come together when a chat starts. */
const CHANGED_MS = 150

export function createProjectsStore(connection: Connection): ProjectsStore {
  const listeners = new Set<() => void>()
  let known = false
  /** The server's list as last read. */
  let read: ServerProject[] = []
  /** The same with our changes over it: what everyone sees. */
  let shown: readonly ServerProject[] = []
  let byId = new Map<string, SessionEntry>()
  const patches = new Map<string, Partial<ServerSession>>()
  const removed = new Set<string>()
  let reading: Promise<void> | undefined
  /** Asked for while a read was under way: that read may be from before the change. */
  let again = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function settle() {
    // A change of ours the server now says too is done with; one it doesn't have yet stays.
    const here = new Set<string>()
    for (const project of read)
      for (const session of project.sessions) {
        here.add(session.id)
        const patch = patches.get(session.id)
        if (!patch) continue
        for (const key of Object.keys(patch) as (keyof ServerSession)[])
          if (session[key] === patch[key]) delete patch[key]
        if (Object.keys(patch).length === 0) patches.delete(session.id)
      }
    for (const id of removed) if (!here.has(id)) removed.delete(id)
  }

  function build() {
    const index = new Map<string, SessionEntry>()
    shown = read.map((project) => {
      let sessions = project.sessions
      if (sessions.some((session) => patches.has(session.id) || removed.has(session.id)))
        sessions = sessions.flatMap((session) => {
          if (removed.has(session.id)) return []
          const patch = patches.get(session.id)
          return [patch ? { ...session, ...patch } : session]
        })
      const next = sessions === project.sessions ? project : { ...project, sessions }
      for (const session of next.sessions) index.set(session.id, { session, project: next })
      return next
    })
    byId = index
    for (const listener of listeners) listener()
  }

  function refresh(): Promise<void> {
    if (reading) {
      again = true
      return reading
    }
    reading = connection
      .request('projects.list', {})
      .then(({ projects }) => {
        known = true
        read = projects
        settle()
        build()
      })
      .catch(() => {
        // Not read (the connection went): the reconnect reads it again.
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

  connection.on('projects.changed', () => {
    clearTimeout(timer)
    timer = setTimeout(() => void refresh(), CHANGED_MS)
  })
  // Settled, snoozed or woken, by any client: the list says the same, without a read.
  connection.on('thread.lifecycle', ({ threadId, lifecycle }) => {
    let found = false
    read = read.map((project) => {
      if (!project.sessions.some((session) => session.id === threadId)) return project
      found = true
      return {
        ...project,
        sessions: project.sessions.map((session) =>
          session.id === threadId ? { ...session, lifecycle } : session,
        ),
      }
    })
    if (found) build()
  })
  connection.onResync(() => void refresh())
  void refresh()

  return {
    get known() {
      return known
    },
    projects: () => shown,
    session: (threadId) => byId.get(threadId),
    refresh,
    patch(threadId, change) {
      patches.set(threadId, { ...patches.get(threadId), ...change })
      build()
    },
    remove(threadId, back = false) {
      if (back) removed.delete(threadId)
      else {
        removed.add(threadId)
        patches.delete(threadId)
      }
      build()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
