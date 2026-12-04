import type { ProviderId, ResultOf } from '@harness/contracts'
import { applyProjectOrder, applySessionOrder, type SessionOrder } from './sidebar-order.js'
import type { Project } from './ui/Sidebar.js'

type Session = Project['sessions'][number]
type Lifecycle = Session['lifecycle']
type ServerProject = ResultOf<'projects.list'>['projects'][number]
type ServerSession = ServerProject['sessions'][number]
type SessionLocation = { projectIndex: number; sessionIndex: number }
type ProjectSessionChanges = { source: Project[]; locations: SessionLocation[] }
type SessionIndexMutation =
  | {
      kind: 'promote'
      threadId: string
      projectIndex: number
      sessionIndex: number
    }
  | {
      kind: 'remove'
      threadId: string
      projectIndex: number
      sessionIndex: number
    }
  | {
      /** Chats of one project left out together: their ids, and their positions in rising order. */
      kind: 'hide'
      threadIds: ReadonlySet<string>
      projectIndex: number
      sessionIndexes: readonly number[]
    }
type SessionIndexOverlay = {
  source: Project[]
  mutations: SessionIndexMutation[]
}

const sessionIndexes = new WeakMap<Project[], Map<string, SessionLocation>>()
const sessionIndexOverlays = new WeakMap<Project[], SessionIndexOverlay>()
const sessionChanges = new WeakMap<Project[], ProjectSessionChanges>()
const MAX_RETAINED_SESSION_CHANGES = 32
// A reorder becomes one small arithmetic transform instead of thousands of
// copied map entries. Materialize after a bounded chain so every lookup stays
// constant-space and has a strict upper limit.
const MAX_SESSION_INDEX_OVERLAY_MUTATIONS = 64

function locationsFor(projects: Project[]): Map<string, SessionLocation> {
  const cached = sessionIndexes.get(projects)
  if (cached) return cached

  const locations = new Map<string, SessionLocation>()
  for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
    const sessions = projects[projectIndex]!.sessions
    for (let sessionIndex = 0; sessionIndex < sessions.length; sessionIndex += 1) {
      const id = sessions[sessionIndex]!.id
      if (!locations.has(id)) locations.set(id, { projectIndex, sessionIndex })
    }
  }
  sessionIndexes.set(projects, locations)
  return locations
}

function locationFor(projects: Project[], threadId: string): SessionLocation | undefined {
  let locations = sessionIndexes.get(projects)
  const overlay = locations ? undefined : sessionIndexOverlays.get(projects)
  if (overlay) {
    const inherited = locationFor(overlay.source, threadId)
    if (!inherited) return undefined
    const transformed = transformSessionLocation(inherited, threadId, overlay.mutations)
    if (!transformed) return undefined
    if (projects[transformed.projectIndex]?.sessions[transformed.sessionIndex]?.id === threadId) {
      return transformed
    }
    // An in-place mutation invalidated the immutable overlay. Rebuild below.
    sessionIndexOverlays.delete(projects)
  }

  locations ??= locationsFor(projects)
  const cached = locations.get(threadId)
  if (!cached) return undefined
  if (projects[cached.projectIndex]?.sessions[cached.sessionIndex]?.id === threadId) {
    return cached
  }

  // A caller that mutates an array in place breaks the immutable fast path.
  // Rebuild once and stay correct instead of returning the wrong chat.
  sessionIndexes.delete(projects)
  locations = locationsFor(projects)
  return locations.get(threadId)
}

/** Apply move-to-front and deletion shifts without rebuilding the full index. */
function transformSessionLocation(
  source: SessionLocation,
  threadId: string,
  mutations: readonly SessionIndexMutation[],
): SessionLocation | undefined {
  let sessionIndex = source.sessionIndex
  for (const mutation of mutations) {
    if (mutation.projectIndex !== source.projectIndex) continue
    if (mutation.kind === 'promote') {
      if (mutation.threadId === threadId) sessionIndex = 0
      else if (sessionIndex < mutation.sessionIndex) sessionIndex += 1
      continue
    }
    if (mutation.kind === 'hide') {
      if (mutation.threadIds.has(threadId)) return undefined
      sessionIndex -= countBelow(mutation.sessionIndexes, sessionIndex)
      continue
    }
    if (mutation.threadId === threadId) return undefined
    if (sessionIndex > mutation.sessionIndex) sessionIndex -= 1
  }
  return { projectIndex: source.projectIndex, sessionIndex }
}

/** How many of the rising positions lie before `position`. */
function countBelow(positions: readonly number[], position: number): number {
  let low = 0
  let high = positions.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (positions[middle]! < position) low = middle + 1
    else high = middle
  }
  return low
}

function inheritSessionIndex(source: Project[], target: Project[]): void {
  const locations = sessionIndexes.get(source)
  if (locations) {
    sessionIndexes.set(target, locations)
    return
  }
  const overlay = sessionIndexOverlays.get(source)
  if (overlay) sessionIndexOverlays.set(target, overlay)
}

/** Flatten immutable reorder history, then periodically reset it to one exact map. */
function appendSessionIndexMutations(
  source: Project[],
  target: Project[],
  mutations: readonly SessionIndexMutation[],
): void {
  const inherited = sessionIndexOverlays.get(source)
  if (
    inherited &&
    !sessionIndexes.has(source) &&
    inherited.mutations.length + mutations.length > MAX_SESSION_INDEX_OVERLAY_MUTATIONS
  ) {
    locationsFor(target)
    return
  }
  if (!inherited || sessionIndexes.has(source)) {
    sessionIndexOverlays.set(target, { source, mutations: [...mutations] })
    return
  }
  sessionIndexOverlays.set(target, {
    source: inherited.source,
    mutations: [...inherited.mutations, ...mutations],
  })
}

/** Returns and releases precise immutable update locations for one render transition. */
export function takeProjectSessionChanges(
  source: Project[],
  target: Project[],
): readonly SessionLocation[] | undefined {
  const changes = sessionChanges.get(target)
  sessionChanges.delete(target)
  return changes?.source === source ? changes.locations : undefined
}

function recordSessionChange(
  source: Project[],
  target: Project[],
  location: SessionLocation,
): void {
  recordSessionChanges(source, target, [location])
}

function recordSessionChanges(
  source: Project[],
  target: Project[],
  changedLocations: readonly SessionLocation[],
): void {
  const inherited = sessionChanges.get(source)
  const root = inherited?.source ?? source
  const locations = inherited ? [...inherited.locations] : []
  for (const location of changedLocations) {
    const existing = locations.findIndex(
      (candidate) =>
        candidate.projectIndex === location.projectIndex &&
        candidate.sessionIndex === location.sessionIndex,
    )
    if (existing < 0) {
      // Exact hints are deliberately capped. Stop as soon as this transition
      // cannot be retained instead of doing a quadratic duplicate scan across
      // a large status or lifecycle burst that will be rebuilt once anyway.
      if (locations.length >= MAX_RETAINED_SESSION_CHANGES) return
      locations.push(location)
    } else locations[existing] = location
  }
  sessionChanges.set(target, { source: root, locations })
}

export function findSession(projects: Project[], threadId: string | undefined) {
  if (!threadId) return undefined
  const location = locationFor(projects, threadId)
  if (!location) return undefined
  const project = projects[location.projectIndex]
  const session = project?.sessions[location.sessionIndex]
  return project && session ? { project, session } : undefined
}

/**
 * Update one chat while retaining every unrelated project and session.
 *
 * Status pushes are common when several chats work at once. Copying every
 * project and every session for one changed row made that cost grow with the
 * complete sidebar. The search is still linear, but allocation is limited to
 * the two arrays and one project that actually changed.
 */
export function updateSession(
  projects: Project[],
  threadId: string,
  update: (session: Session) => Session,
): Project[] {
  const location = locationFor(projects, threadId)
  if (!location) return projects
  const project = projects[location.projectIndex]!
  const current = project.sessions[location.sessionIndex]!
  const updated = update(current)
  if (updated === current) return projects

  const sessions = [...project.sessions]
  sessions[location.sessionIndex] = updated
  const next = [...projects]
  next[location.projectIndex] = { ...project, sessions }
  if (updated.id === current.id) {
    inheritSessionIndex(projects, next)
    recordSessionChange(projects, next, location)
  }
  return next
}

/** A chat's sidebar row once the chat moved to another provider, agent or account. */
export function sessionOnProvider(
  session: Session,
  place: { provider: ProviderId; agent?: string | undefined; accountId?: string | undefined },
): Session {
  if (
    session.provider === place.provider &&
    session.agent === place.agent &&
    session.accountId === place.accountId &&
    session.connectionId === undefined
  )
    return session
  const { agent: _agent, accountId: _accountId, connectionId: _connectionId, ...rest } = session
  return {
    ...rest,
    provider: place.provider,
    ...(place.agent ? { agent: place.agent } : {}),
    ...(place.accountId ? { accountId: place.accountId } : {}),
  }
}

/** Update a known set of chats without scanning every sidebar row. */
export function updateSessions<Value>(
  projects: Project[],
  updates: ReadonlyMap<string, Value>,
  update: (session: Session, value: Value) => Session,
): Project[] {
  let next: Project[] | undefined
  const copiedSessions = new Map<number, Session[]>()
  const changedLocations: SessionLocation[] = []
  let idsStable = true

  for (const [threadId, value] of updates) {
    const location = locationFor(projects, threadId)
    if (!location) continue
    const project = projects[location.projectIndex]!
    let sessions = copiedSessions.get(location.projectIndex)
    const current = sessions?.[location.sessionIndex] ?? project.sessions[location.sessionIndex]!
    const updated = update(current, value)
    if (updated === current) continue

    next ??= [...projects]
    if (!sessions) {
      sessions = [...project.sessions]
      copiedSessions.set(location.projectIndex, sessions)
      next[location.projectIndex] = { ...project, sessions }
    }
    sessions[location.sessionIndex] = updated
    changedLocations.push(location)
    if (updated.id !== current.id) idsStable = false
  }

  if (!next) return projects
  if (idsStable) {
    inheritSessionIndex(projects, next)
    recordSessionChanges(projects, next, changedLocations)
  }
  return next
}

export function promoteSession(projects: Project[], threadId: string): Project[] {
  const location = locationFor(projects, threadId)
  if (!location || location.sessionIndex === 0) return projects
  const project = projects[location.projectIndex]!
  const sessions = [...project.sessions]
  const [session] = sessions.splice(location.sessionIndex, 1)
  if (!session) return projects
  sessions.unshift(session)
  const next = [...projects]
  next[location.projectIndex] = { ...project, sessions }
  appendSessionIndexMutations(projects, next, [
    {
      kind: 'promote',
      threadId,
      projectIndex: location.projectIndex,
      sessionIndex: location.sessionIndex,
    },
  ])
  return next
}

export function removeSession(projects: Project[], threadId: string): Project[] {
  const location = locationFor(projects, threadId)
  if (!location) return projects
  const project = projects[location.projectIndex]!
  const sessions = [...project.sessions]
  sessions.splice(location.sessionIndex, 1)
  const next = [...projects]
  next[location.projectIndex] = { ...project, sessions }
  appendSessionIndexMutations(projects, next, [
    {
      kind: 'remove',
      threadId,
      projectIndex: location.projectIndex,
      sessionIndex: location.sessionIndex,
    },
  ])
  return next
}

/** A rename or pin made in this window that the server has not answered yet. */
export type SessionEdit = { title?: string | undefined; pinned?: boolean | undefined }

/**
 * A server list with the renames and pins this window is still saving. A list
 * the server read before such an edit can arrive after it, and would put the
 * old title or pin back until the next list. Returns the same list when it
 * already agrees with every edit.
 */
export function withSessionEdits(
  snapshot: ServerProject[],
  edits: ReadonlyMap<string, SessionEdit>,
): ServerProject[] {
  if (edits.size === 0) return snapshot
  let changed = false
  const projects = snapshot.map((project) => {
    let sessions: ServerSession[] | undefined
    for (let index = 0; index < project.sessions.length; index += 1) {
      const session = project.sessions[index]!
      const edit = edits.get(session.id)
      if (!edit) continue
      const title = edit.title ?? session.title
      const pinned = edit.pinned ?? session.pinned ?? false
      if (title === session.title && pinned === (session.pinned ?? false)) continue
      sessions ??= [...project.sessions]
      sessions[index] = { ...session, title, pinned }
    }
    if (!sessions) return project
    changed = true
    return { ...project, sessions }
  })
  return changed ? projects : snapshot
}

/**
 * A server list without the chats this window deleted. A list the server read
 * before a delete can arrive after it, and must not bring the chat back. Thread
 * ids are never reused, so a deleted id stays deleted. Returns the same list
 * when it holds none of them.
 */
export function withoutDeletedSessions(
  snapshot: ServerProject[],
  deleted: ReadonlySet<string>,
): ServerProject[] {
  if (deleted.size === 0) return snapshot
  let changed = false
  const projects = snapshot.map((project) => {
    if (!project.sessions.some((session) => deleted.has(session.id))) return project
    changed = true
    return { ...project, sessions: project.sessions.filter((session) => !deleted.has(session.id)) }
  })
  return changed ? projects : snapshot
}

/** A project as last shown without some of its chats, kept while the same chats stay hidden. */
const hiddenSessionProjects = new WeakMap<
  Project,
  { ids: ReadonlySet<string>; project: Project; sessionIndexes: readonly number[] }
>()

function sameIds(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const id of right) if (!left.has(id)) return false
  return true
}

/**
 * The sidebar without the chats that wait for Undo. Each hidden chat is found
 * through the session index rather than a scan of every chat, and only the
 * project holding it is copied, once for as long as the same chats of it stay
 * hidden. A status change elsewhere during the Undo window then keeps every
 * project as it was, and the rail's per-project caches and rows with it.
 * A project's hidden chats are one step for later lookups however many they
 * are, so deleting all chats of a large project keeps the session index too.
 */
export function withoutHiddenSessions(
  projects: Project[],
  hiddenIds: readonly string[],
): Project[] {
  if (hiddenIds.length === 0) return projects
  const hiddenByProject = new Map<number, Set<string>>()
  for (const id of hiddenIds) {
    const location = locationFor(projects, id)
    if (!location) continue
    const ids = hiddenByProject.get(location.projectIndex)
    if (!ids) hiddenByProject.set(location.projectIndex, new Set([id]))
    else ids.add(id)
  }
  if (hiddenByProject.size === 0) return projects
  const next = [...projects]
  const hides: SessionIndexMutation[] = []
  for (const [projectIndex, ids] of hiddenByProject) {
    const source = projects[projectIndex]!
    let shown = hiddenSessionProjects.get(source)
    if (!shown || !sameIds(shown.ids, ids)) {
      const sessions: Session[] = []
      const sessionIndexes: number[] = []
      for (let sessionIndex = 0; sessionIndex < source.sessions.length; sessionIndex += 1) {
        const session = source.sessions[sessionIndex]!
        if (ids.has(session.id)) sessionIndexes.push(sessionIndex)
        else sessions.push(session)
      }
      shown = { ids, project: { ...source, sessions }, sessionIndexes }
      hiddenSessionProjects.set(source, shown)
    }
    next[projectIndex] = shown.project
    hides.push({
      kind: 'hide',
      threadIds: shown.ids,
      projectIndex,
      sessionIndexes: shown.sessionIndexes,
    })
  }
  // The filtered list answers lookups through its source's index: a chat after
  // hidden ones moves up by how many of them lie before it, instead of a rebuild
  // of every chat's location on the first lookup. Each project is one step of
  // the chain. A chain that would pass the cap is left to a rebuild.
  const inherited = sessionIndexes.has(projects) ? undefined : sessionIndexOverlays.get(projects)
  const chained = inherited?.mutations.length ?? 0
  if (chained + hides.length <= MAX_SESSION_INDEX_OVERLAY_MUTATIONS) {
    appendSessionIndexMutations(projects, next, hides)
  }
  return next
}

/**
 * The sidebar while Stops are on their way: a chat the user stopped, mapped to when, shows
 * as idle since then instead of running. The chat itself stops showing work at the click,
 * and its row follows at once rather than when the server has ended the turn. Returns the
 * same list when none of those chats still shows as running.
 */
export function withStoppingSessions(
  projects: Project[],
  stopping: ReadonlyMap<string, number>,
): Project[] {
  if (stopping.size === 0) return projects
  return updateSessions(projects, stopping, (session, stoppedAt) =>
    session.status === 'starting' || session.status === 'working'
      ? { ...session, status: 'idle', statusSince: stoppedAt }
      : session,
  )
}

/** Convert, order, and reconcile the server snapshot in one pass without a temporary UI tree. */
export function reconcileProjectList(
  current: Project[],
  snapshot: ServerProject[],
  projectOrder: readonly string[],
  sessionOrder: SessionOrder,
  now = Date.now(),
): Project[] {
  const orderedProjects = applyProjectOrder(snapshot, projectOrder)
  let currentByPath: Map<string, Project> | undefined
  let treeChanged = current.length !== orderedProjects.length
  let exactSessionChanges = current.length === orderedProjects.length
  const changedLocations: SessionLocation[] = []
  const projects: Project[] = []

  for (let projectIndex = 0; projectIndex < orderedProjects.length; projectIndex += 1) {
    const project = orderedProjects[projectIndex]!
    let previous = current[projectIndex]
    if (previous?.path !== project.path) {
      exactSessionChanges = false
      currentByPath ??= new Map(current.map((entry) => [entry.path, entry]))
      previous = currentByPath.get(project.path)
    }
    if (!previous) {
      treeChanged = true
      projects.push(materializeProject(project, sessionOrder, now))
      continue
    }

    const orderedSessions = applySessionOrder(project.path, project.sessions, sessionOrder)
    if (
      previous.name !== project.name ||
      previous.pinned !== project.pinned ||
      Boolean(previous.chat) !== Boolean(project.chat) ||
      previous.sessions.length !== orderedSessions.length
    ) {
      exactSessionChanges = false
    }

    let currentById: Map<string, Session> | undefined
    let sessionsChanged = previous.sessions.length !== orderedSessions.length
    // A chat whose thread.start is still in flight exists only on this client;
    // keep it on top, where it was added, until its real id replaces it. Such a
    // row can never match the snapshot, so the project is always copied.
    const sessions = previous.sessions.filter((session) => session.id.startsWith('pending:'))
    for (let sessionIndex = 0; sessionIndex < orderedSessions.length; sessionIndex += 1) {
      const session = orderedSessions[sessionIndex]!
      let prior = previous.sessions[sessionIndex]
      if (prior?.id !== session.id) {
        exactSessionChanges = false
        currentById ??= new Map(previous.sessions.map((entry) => [entry.id, entry]))
        prior = currentById.get(session.id)
      }
      const next = reconcileServerSession(prior, session, now)
      sessions.push(next)
      if (next !== previous.sessions[sessionIndex]) {
        sessionsChanged = true
        if (exactSessionChanges) {
          if (changedLocations.length < MAX_RETAINED_SESSION_CHANGES) {
            changedLocations.push({ projectIndex, sessionIndex })
          } else {
            exactSessionChanges = false
            changedLocations.length = 0
          }
        }
      }
    }

    const sameProject =
      previous.name === project.name &&
      previous.pinned === project.pinned &&
      Boolean(previous.chat) === Boolean(project.chat) &&
      !sessionsChanged
    const next = sameProject
      ? previous
      : {
          path: project.path,
          name: project.name,
          pinned: project.pinned,
          ...(project.chat ? { chat: true } : {}),
          sessions: sessionsChanged ? sessions : previous.sessions,
        }
    projects.push(next)
    if (next !== current[projectIndex]) treeChanged = true
  }

  if (!treeChanged) return current
  if (
    exactSessionChanges &&
    changedLocations.length > 0 &&
    changedLocations.length <= MAX_RETAINED_SESSION_CHANGES
  ) {
    inheritSessionIndex(current, projects)
    recordSessionChanges(current, projects, changedLocations)
  }
  return projects
}

function materializeProject(
  project: ServerProject,
  sessionOrder: SessionOrder,
  now: number,
): Project {
  return {
    path: project.path,
    name: project.name,
    pinned: project.pinned,
    ...(project.chat ? { chat: true } : {}),
    sessions: applySessionOrder(project.path, project.sessions, sessionOrder).map((session) =>
      reconcileServerSession(undefined, session, now),
    ),
  }
}

function reconcileServerSession(
  current: Session | undefined,
  snapshot: ServerSession,
  now: number,
): Session {
  const status = snapshot.status ?? (snapshot.running ? 'working' : 'idle')
  const statusSince =
    current?.status === status ? current.statusSince : snapshot.running ? now : snapshot.createdAt
  const lifecycle = snapshot.lifecycle ?? DEFAULT_ACTIVE_LIFECYCLE
  const sameLifecycle = current ? lifecycleEqual(current.lifecycle, lifecycle) : false
  const agent = snapshot.agent || undefined
  const connectionId = snapshot.connectionId || undefined
  const accountId = snapshot.accountId || undefined
  const continuedFrom = snapshot.continuedFrom || undefined
  const pinned = snapshot.pinned ?? false
  const unread = snapshot.unread ?? false
  const worktreeBranch = snapshot.worktreeBranch || undefined
  if (
    current?.title === snapshot.title &&
    current.provider === snapshot.provider &&
    current.agent === agent &&
    current.connectionId === connectionId &&
    current.accountId === accountId &&
    current.continuedFrom === continuedFrom &&
    current.createdAt === snapshot.createdAt &&
    current.status === status &&
    current.statusSince === statusSince &&
    sameLifecycle &&
    current.unread === unread &&
    current.pinned === pinned &&
    current.worktreeBranch === worktreeBranch
  ) {
    return current
  }
  return {
    id: snapshot.id,
    title: snapshot.title,
    provider: snapshot.provider,
    ...(agent ? { agent } : {}),
    ...(connectionId ? { connectionId } : {}),
    ...(accountId ? { accountId } : {}),
    ...(continuedFrom ? { continuedFrom } : {}),
    createdAt: snapshot.createdAt,
    statusSince,
    status,
    lifecycle: sameLifecycle && current ? current.lifecycle : lifecycle,
    unread,
    pinned,
    ...(worktreeBranch ? { worktreeBranch } : {}),
  }
}

const DEFAULT_ACTIVE_LIFECYCLE: Lifecycle = Object.freeze({ state: 'active', keepActive: false })

function lifecycleEqual(current: Lifecycle, snapshot: Lifecycle): boolean {
  if (current.state !== snapshot.state) return false
  if (current.state === 'active' && snapshot.state === 'active') {
    return current.keepActive === snapshot.keepActive && current.wokeAt === snapshot.wokeAt
  }
  if (current.state === 'settled' && snapshot.state === 'settled') {
    return current.settledAt === snapshot.settledAt && current.reason === snapshot.reason
  }
  if (current.state === 'snoozed' && snapshot.state === 'snoozed') {
    return current.snoozedAt === snapshot.snoozedAt && current.wakeAt === snapshot.wakeAt
  }
  return false
}

export function markSessionRead(session: Session): Session {
  const status = session.status === 'ready' ? 'idle' : session.status
  const lifecycle =
    session.lifecycle.state === 'active' && session.lifecycle.wokeAt !== undefined
      ? { state: 'active' as const, keepActive: session.lifecycle.keepActive }
      : session.lifecycle

  if (!session.unread && status === session.status && lifecycle === session.lifecycle) {
    return session
  }

  return { ...session, unread: false, status, lifecycle }
}
