/**
 * Applies the chats a `projects.changed` names to the list a window holds, as the server
 * computed them (apps/server/src/project-list-changes.ts). Projects it does not name keep
 * their objects, so nothing downstream rebuilds for them.
 */
import type { ProjectSessionsChange } from '@harness/contracts'
import type { ServerProject, ServerSession } from './types'

/** The list with the changes applied, or `undefined` when they do not fit it: read it again. */
export function applyProjectSessionsChanges(
  projects: readonly ServerProject[],
  changes: readonly ProjectSessionsChange[],
): ServerProject[] | undefined {
  const byPath = new Map(changes.map((change) => [change.path, change]))
  if (byPath.size !== changes.length) return undefined
  let applied = 0
  const next: ServerProject[] = []
  for (const project of projects) {
    const change = byPath.get(project.path)
    if (!change) {
      next.push(project)
      continue
    }
    applied += 1
    const sessions = applySessions(project.sessions, change)
    if (!sessions) return undefined
    next.push({ ...project, sessions })
  }
  return applied === byPath.size ? next : undefined
}

function applySessions(
  current: readonly ServerSession[],
  change: ProjectSessionsChange,
): ServerSession[] | undefined {
  const removed = new Set(change.remove)
  const updates = new Map(change.update?.map((session) => [session.id, session]))
  let sessions = current.filter((session) => !removed.has(session.id))
  if (sessions.length + removed.size !== current.length) return undefined
  let found = 0
  sessions = sessions.map((session) => {
    const next = updates.get(session.id)
    if (!next) return session
    found += 1
    return next
  })
  if (found !== updates.size) return undefined
  if (change.insert?.length) {
    const ids = new Set(sessions.map(({ id }) => id))
    for (const { index, session } of change.insert) {
      if (index > sessions.length || ids.has(session.id)) return undefined
      ids.add(session.id)
      sessions.splice(index, 0, session)
    }
  }
  if (change.order) {
    if (change.order.length !== sessions.length) return undefined
    const byId = new Map(sessions.map((session) => [session.id, session]))
    const ordered: ServerSession[] = []
    for (const id of change.order) {
      const session = byId.get(id)
      if (!session) return undefined
      byId.delete(id)
      ordered.push(session)
    }
    sessions = ordered
  }
  return sessions
}
