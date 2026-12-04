export type SessionOrderProject = {
  path: string
  sessions: ReadonlyArray<{ id: string }>
}

type CachedProjectOrder = {
  sessions: SessionOrderProject['sessions']
  ids: string[]
  seen: number
}

/**
 * Returns JSON only when chat membership or ordering changed.
 *
 * Project state uses structural copies, so an ordinary status change replaces
 * one session array. Rechecking only that array avoids rebuilding and
 * serializing every chat id in a large workspace for an order that is stable.
 *
 * The saved record is shared by every window of the app, and each window passes
 * only the projects it reordered. `saved` reads what is stored at the moment of
 * the write: a project this window did not just change keeps the order stored
 * for it, so two windows ordering different projects keep both. Only a project
 * that left this window's list is dropped.
 */
export function createSessionOrderSerializer(): (
  projects: ReadonlyArray<SessionOrderProject>,
  saved?: () => Readonly<Record<string, readonly string[]>>,
) => string | undefined {
  const cache = new Map<string, CachedProjectOrder>()
  let generation = 0
  let initialized = false

  return (projects, saved) => {
    generation += 1
    let changed = !initialized
    const written = new Set<string>()

    for (const project of projects) {
      const current = cache.get(project.path)
      if (current?.sessions === project.sessions) {
        current.seen = generation
        continue
      }
      if (current && sameSessionIds(current.ids, project.sessions)) {
        current.sessions = project.sessions
        current.seen = generation
        continue
      }
      cache.set(project.path, {
        sessions: project.sessions,
        ids: project.sessions.map((session) => session.id),
        seen: generation,
      })
      written.add(project.path)
      changed = true
    }

    const dropped = new Set<string>()
    for (const [path, project] of cache) {
      if (project.seen === generation) continue
      cache.delete(path)
      dropped.add(path)
      changed = true
    }

    if (!changed) return undefined
    initialized = true
    const order = new Map<string, readonly string[]>()
    if (saved) {
      for (const [path, ids] of Object.entries(saved())) {
        if (!dropped.has(path)) order.set(path, ids)
      }
    }
    for (const project of projects) {
      if (written.has(project.path) || !order.has(project.path)) {
        order.set(project.path, cache.get(project.path)!.ids)
      }
    }
    return JSON.stringify(Object.fromEntries(order))
  }
}

function sameSessionIds(ids: string[], sessions: SessionOrderProject['sessions']): boolean {
  if (ids.length !== sessions.length) return false
  for (let index = 0; index < ids.length; index += 1) {
    if (ids[index] !== sessions[index]?.id) return false
  }
  return true
}
