import type { DataOf, ProjectSessionsChange, ResultOf } from '@harness/contracts'

type ProjectList = ResultOf<'projects.list'>
type ProjectResult = ProjectList['projects'][number]
type SessionResult = ProjectResult['sessions'][number]
type ListChange = DataOf<'projects.changed'>

/**
 * A change whose encoded chats would be larger than this goes out as a plain "read
 * the list again": past it, one read costs a client about as much as the patch.
 */
export const MAX_SESSIONS_CHANGE_BYTES = 64 * 1024

/** Equal as JSON: an `undefined` field counts as absent, as it does on the wire. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const other = b as unknown[]
    return a.length === other.length && a.every((value, index) => sameJson(value, other[index]))
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const key of keys) if (!sameJson(left[key], right[key])) return false
  return true
}

/** Whether two projects are the same apart from their chats. */
function sameProject(a: ProjectResult, b: ProjectResult): boolean {
  const { sessions: _a, ...left } = a
  const { sessions: _b, ...right } = b
  return sameJson(left, right)
}

function diffSessions(
  path: string,
  before: readonly SessionResult[],
  after: readonly SessionResult[],
): ProjectSessionsChange | undefined {
  const previous = new Map(before.map((session) => [session.id, session]))
  const kept = new Set(after.map((session) => session.id))
  const remove = before.filter((session) => !kept.has(session.id)).map((session) => session.id)
  const update: SessionResult[] = []
  const insert: { index: number; session: SessionResult }[] = []
  after.forEach((session, index) => {
    const old = previous.get(session.id)
    if (old === undefined) insert.push({ index, session })
    else if (old !== session && !sameJson(old, session)) update.push(session)
  })
  // What a client gets from remove, update and insert alone; `order` only when that differs.
  const ids = before.filter((session) => kept.has(session.id)).map((session) => session.id)
  for (const { index, session } of insert) ids.splice(index, 0, session.id)
  const ordered = ids.length === after.length && ids.every((id, index) => id === after[index]!.id)
  if (!remove.length && !update.length && !insert.length && ordered) return undefined
  return {
    path,
    ...(remove.length ? { remove } : {}),
    ...(update.length ? { update } : {}),
    ...(insert.length ? { insert } : {}),
    ...(ordered ? {} : { order: after.map((session) => session.id) }),
  }
}

/**
 * The chats that changed from one list to the next, per project, or `undefined` when a
 * project itself changed (added, removed, moved, renamed, pinned): clients read those.
 */
export function diffProjectLists(
  before: ProjectList,
  after: ProjectList,
): ProjectSessionsChange[] | undefined {
  if (before === after) return []
  if (before.projects.length !== after.projects.length) return undefined
  const changes: ProjectSessionsChange[] = []
  for (let index = 0; index < after.projects.length; index += 1) {
    const old = before.projects[index]!
    const project = after.projects[index]!
    if (old === project) continue
    if (old.path !== project.path || !sameProject(old, project)) return undefined
    if (old.sessions === project.sessions) continue
    const change = diffSessions(project.path, old.sessions, project.sessions)
    if (change) changes.push(change)
  }
  return changes
}

/**
 * A list with changes applied, as a client applies them, or `undefined` when they do not
 * fit it (a project or chat they name is missing): such a client reads the list again.
 */
export function applyProjectSessionsChanges(
  list: ProjectList,
  changes: readonly ProjectSessionsChange[],
): ProjectList | undefined {
  const byPath = new Map(changes.map((change) => [change.path, change]))
  if (byPath.size !== changes.length) return undefined
  let applied = 0
  const projects = list.projects.map((project) => {
    const change = byPath.get(project.path)
    if (!change) return project
    applied += 1
    const sessions = applySessionsChange(project.sessions, change)
    return sessions ? { ...project, sessions } : undefined
  })
  if (applied !== byPath.size || projects.some((project) => project === undefined)) return undefined
  return { ...list, projects: projects as ProjectResult[] }
}

function applySessionsChange(
  current: readonly SessionResult[],
  change: ProjectSessionsChange,
): SessionResult[] | undefined {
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
  for (const { index, session } of change.insert ?? []) {
    if (index > sessions.length || sessions.some(({ id }) => id === session.id)) return undefined
    sessions.splice(index, 0, session)
  }
  if (change.order) {
    if (change.order.length !== sessions.length) return undefined
    const byId = new Map(sessions.map((session) => [session.id, session]))
    const ordered = change.order.map((id) => byId.get(id))
    if (ordered.some((session) => session === undefined) || byId.size !== sessions.length)
      return undefined
    sessions = ordered as SessionResult[]
  }
  return sessions
}

/**
 * The list's revisions. Each change announced gets the next revision and, when only chats
 * changed, what changed since the list of the revision before. A list read carries the
 * revision only when it is that same list, so a client holding a revision always holds
 * exactly the list the next change starts from.
 */
export function createProjectListRevisions(options: {
  /** The list as `projects.list` would answer it now. */
  read: () => ProjectList
  /** The first revision; a server start begins past every earlier start's numbers. */
  start?: number
  maxChangeBytes?: number
}) {
  let base: ProjectList | undefined
  let revision = options.start ?? Date.now()
  const maxBytes = options.maxChangeBytes ?? MAX_SESSIONS_CHANGE_BYTES
  return {
    /** The revision a `projects.list` reply with this list carries, when it has one. */
    revisionOf(list: ProjectList = options.read()): number | undefined {
      if (base !== undefined && list !== base) {
        const changes = diffProjectLists(base, list)
        if (changes === undefined || changes.length > 0) return undefined
      }
      base = list
      return revision
    },
    /** The `projects.changed` payload for a change just made. */
    changed(): ListChange {
      const list = options.read()
      const previous = base
      base = list
      revision += 1
      const sessions = previous === undefined ? undefined : diffProjectLists(previous, list)
      if (sessions === undefined) return { revision }
      if (JSON.stringify(sessions).length > maxBytes) return { revision }
      return { revision, sessions }
    },
  }
}
