import type {
  LostBackground,
  ResultOf,
  ThreadBackground,
  ThreadInboxStatus,
} from '@harness/contracts'
import type { StoredProject, StoredSidebarThread } from './store.js'

type ProjectList = ResultOf<'projects.list'>
type ProjectResult = ProjectList['projects'][number]
type SessionResult = ProjectResult['sessions'][number]

export type ProjectListState = {
  isTurnRunning: (threadId: string) => boolean
  inboxStatus: (threadId: string, queued: boolean, unread: boolean) => ThreadInboxStatus
  /** A turn of the chat runs outside TasteCode, in its provider's CLI or app. */
  isRunningElsewhere?: ((threadId: string) => boolean) | undefined
  /** The chat's last turn was cut when the app closed (and none has ended since). */
  isStopped?: ((threadId: string) => boolean) | undefined
  /** It goes on by itself in a moment with what that cut off. */
  goesOnSoon?: ((threadId: string) => boolean) | undefined
  /**
   * What the chat goes on with outside its turn, what of it was lost, and the chats that write
   * beside it: each the same object until it changes.
   */
  background?: ((threadId: string) => ThreadBackground | undefined) | undefined
  lostBackground?: ((threadId: string) => LostBackground | undefined) | undefined
  writingBeside?: ((threadId: string) => readonly string[] | undefined) | undefined
  revision: () => number
  changesSince?: ((revision: number) => readonly string[] | undefined) | undefined
  /**
   * The project folders found missing when they were last looked at: a new set when that
   * changes and the same one otherwise, so an unchanged set keeps the list as it was.
   */
  missingFolders?: (() => ReadonlySet<string>) | undefined
}

type SessionProjection = {
  running: boolean
  status: ThreadInboxStatus
  elsewhere: boolean
  stopped: boolean
  goesOnSoon: boolean
  background: ThreadBackground | undefined
  lostBackground: LostBackground | undefined
  writingBeside: readonly string[] | undefined
  value: SessionResult
}

/** A chat's running state; one running outside TasteCode works there. A chat at rest whose
    last turn was cut when the app closed reads as stopped. */
function sessionState(
  state: ProjectListState,
  threadId: string,
  queued: boolean,
  unread: boolean,
): Omit<SessionProjection, 'value'> {
  const running = state.isTurnRunning(threadId)
  const elsewhere = !running && state.isRunningElsewhere?.(threadId) === true
  const status = state.inboxStatus(threadId, queued, unread)
  const resting = status === 'idle' || status === 'ready'
  return {
    running,
    elsewhere,
    status: elsewhere && (resting || status === 'failed') ? 'working' : status,
    stopped: !running && !elsewhere && resting && state.isStopped?.(threadId) === true,
    goesOnSoon: !running && !elsewhere && resting && state.goesOnSoon?.(threadId) === true,
    background: state.background?.(threadId),
    lostBackground: state.lostBackground?.(threadId),
    writingBeside: state.writingBeside?.(threadId),
  }
}

const sameState = (cached: SessionProjection | undefined, now: Omit<SessionProjection, 'value'>) =>
  cached?.running === now.running &&
  cached.status === now.status &&
  cached.elsewhere === now.elsewhere &&
  cached.stopped === now.stopped &&
  cached.goesOnSoon === now.goesOnSoon &&
  cached.background === now.background &&
  cached.lostBackground === now.lostBackground &&
  cached.writingBeside === now.writingBeside

type ProjectProjection = {
  source: StoredProject
  sessions: SessionResult[]
  missing: boolean
  value: ProjectResult
}

type ProjectGroup = {
  previous: ProjectProjection | undefined
  sessions: SessionResult[]
  unchanged: boolean
}

type ThreadProjectionLocation = {
  thread: StoredSidebarThread
  projectPath: string
  projectIndex: number
  sessionIndex: number
}

/** Retains unchanged response objects and projects only status rows named by the change journal. */
export function createProjectListProjector(
  options: {
    includeDefaults?: boolean
    /** Whether a project is a folder made for a chat without a project. */
    isChatFolder?: (projectPath: string) => boolean
  } = {},
) {
  const sessionProjections = new WeakMap<StoredSidebarThread, SessionProjection>()
  let previousProjects = new Map<string, ProjectProjection>()
  let previousResult: ProjectList | undefined
  let previousProjectSource: StoredProject[] | undefined
  let previousThreadSource: readonly StoredSidebarThread[] | undefined
  let previousQueueSource: ReadonlySet<string> | undefined
  let previousStatusRevision = -1
  let previousMissing: ReadonlySet<string> | undefined
  let previousThreadLocations = new Map<string, ThreadProjectionLocation>()

  return (
    projects: StoredProject[],
    threads: readonly StoredSidebarThread[],
    queuedThreadIds: ReadonlySet<string>,
    state: ProjectListState,
  ): ProjectList => {
    const statusRevision = state.revision()
    const missing = state.missingFolders?.()
    const sameProjectSources =
      projects === previousProjectSource && threads === previousThreadSource
    const sameSources =
      sameProjectSources && queuedThreadIds === previousQueueSource && missing === previousMissing
    if (previousResult && sameSources) {
      if (statusRevision === previousStatusRevision) return previousResult

      const changedThreadIds = state.changesSince?.(previousStatusRevision)
      const incrementalLimit = Math.max(32, Math.floor(threads.length / 4))
      if (changedThreadIds !== undefined && changedThreadIds.length <= incrementalLimit) {
        const changedProjects = new Map<
          string,
          { previous: ProjectProjection; sessions: SessionResult[]; projectIndex: number }
        >()

        for (const threadId of changedThreadIds) {
          const location = previousThreadLocations.get(threadId)
          if (!location) continue
          const previousProject = previousProjects.get(location.projectPath)
          if (!previousProject) continue
          const now = sessionState(
            state,
            threadId,
            queuedThreadIds.has(threadId),
            location.thread.unread,
          )
          const cached = sessionProjections.get(location.thread)
          const session = sameState(cached, now)
            ? cached!.value
            : projectSession(location.thread, now, options.includeDefaults === true)
          if (session !== cached?.value) {
            sessionProjections.set(location.thread, { ...now, value: session })
          }

          let projectChange = changedProjects.get(location.projectPath)
          const previousSession =
            projectChange?.sessions[location.sessionIndex] ??
            previousProject.sessions[location.sessionIndex]
          if (session === previousSession) continue
          if (!projectChange) {
            projectChange = {
              previous: previousProject,
              sessions: [...previousProject.sessions],
              projectIndex: location.projectIndex,
            }
            changedProjects.set(location.projectPath, projectChange)
          }
          projectChange.sessions[location.sessionIndex] = session
        }

        if (changedProjects.size > 0) {
          const projected = [...previousResult.projects]
          const nextProjects = new Map(previousProjects)
          for (const [projectPath, change] of changedProjects) {
            const value = { ...change.previous.value, sessions: change.sessions }
            nextProjects.set(projectPath, {
              source: change.previous.source,
              sessions: change.sessions,
              missing: change.previous.missing,
              value,
            })
            projected[change.projectIndex] = value
          }
          previousProjects = nextProjects
          previousResult = { projects: projected }
        }
        previousStatusRevision = statusRevision
        return previousResult
      }
    }

    const groups = new Map<string, ProjectGroup>()
    const rebuildThreadLocations = !sameProjectSources
    const projectIndexes = rebuildThreadLocations ? new Map<string, number>() : undefined
    for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
      const project = projects[projectIndex]!
      projectIndexes?.set(project.path, projectIndex)
      groups.set(project.path, {
        previous: previousProjects.get(project.path),
        sessions: [],
        unchanged: true,
      })
    }

    const threadLocations = rebuildThreadLocations
      ? new Map<string, ThreadProjectionLocation>()
      : previousThreadLocations
    for (const thread of threads) {
      // A closed chat can no longer be continued or shelved, so it is not
      // listed with the open ones. One that still owns an isolated checkout
      // stays, because its row is the only way to discard that checkout.
      if (thread.closedAt !== undefined && thread.worktreeBranch === undefined) continue
      const group = groups.get(thread.projectPath)
      if (!group) continue
      const projectIndex = rebuildThreadLocations
        ? projectIndexes?.get(thread.projectPath)
        : previousThreadLocations.get(thread.id)?.projectIndex
      if (projectIndex === undefined) continue
      const sessionIndex = group.sessions.length
      const now = sessionState(state, thread.id, queuedThreadIds.has(thread.id), thread.unread)
      const cached = sessionProjections.get(thread)
      const session = sameState(cached, now)
        ? cached!.value
        : projectSession(thread, now, options.includeDefaults === true)
      if (session !== cached?.value) {
        sessionProjections.set(thread, { ...now, value: session })
      }
      if (group.previous?.sessions[group.sessions.length] !== session) group.unchanged = false
      group.sessions.push(session)
      if (rebuildThreadLocations) {
        threadLocations.set(thread.id, {
          thread,
          projectPath: thread.projectPath,
          projectIndex,
          sessionIndex,
        })
      }
    }

    const nextProjects = new Map<string, ProjectProjection>()
    const projected: ProjectResult[] = []
    let unchanged = previousResult?.projects.length === projects.length
    for (let index = 0; index < projects.length; index += 1) {
      const project = projects[index]!
      const group = groups.get(project.path)!
      const previous = group.previous
      const sessions =
        group.unchanged && previous?.sessions.length === group.sessions.length
          ? previous.sessions
          : group.sessions
      const gone = missing?.has(project.path) === true
      const value =
        previous?.source === project && previous.sessions === sessions && previous.missing === gone
          ? previous.value
          : {
              ...project,
              ...(options.isChatFolder?.(project.path) ? { chat: true } : {}),
              ...(gone ? { missing: true } : {}),
              sessions,
            }
      const projection = { source: project, sessions, missing: gone, value }
      nextProjects.set(project.path, projection)
      projected.push(value)
      unchanged &&= previousResult?.projects[index] === value
    }

    previousProjects = nextProjects
    previousProjectSource = projects
    previousThreadSource = threads
    previousQueueSource = queuedThreadIds
    previousStatusRevision = statusRevision
    previousMissing = missing
    previousThreadLocations = threadLocations
    if (unchanged && previousResult) return previousResult
    previousResult = { projects: projected }
    return previousResult
  }
}

function projectSession(
  thread: StoredSidebarThread,
  now: Omit<SessionProjection, 'value'>,
  includeDefaults: boolean,
): SessionResult {
  const { running, status, elsewhere, stopped } = now
  const session: SessionResult = {
    id: thread.id,
    title: thread.title,
    provider: thread.provider,
    ...(thread.agent === undefined ? {} : { agent: thread.agent }),
    ...(thread.connectionId === undefined ? {} : { connectionId: thread.connectionId }),
    ...(thread.accountId === undefined ? {} : { accountId: thread.accountId }),
    ...(thread.continuedFrom === undefined ? {} : { continuedFrom: thread.continuedFrom }),
    createdAt: thread.createdAt,
    running,
  }
  if (elsewhere) session.runningElsewhere = true
  if (includeDefaults || thread.pinned) session.pinned = thread.pinned
  if (thread.pinned && thread.pinOrder) session.pinOrder = thread.pinOrder
  if (includeDefaults || status !== 'idle') session.status = status
  if (includeDefaults || thread.unread) session.unread = thread.unread
  if (stopped) session.stopped = true
  if (now.goesOnSoon) session.goesOnSoon = true
  if (now.background) session.background = now.background
  if (now.lostBackground) session.lostBackground = now.lostBackground
  if (now.writingBeside) session.writingBeside = [...now.writingBeside]
  if (
    includeDefaults ||
    thread.lifecycle.state !== 'active' ||
    thread.lifecycle.keepActive ||
    thread.lifecycle.wokeAt !== undefined
  ) {
    session.lifecycle = thread.lifecycle
  }
  if (thread.worktreeBranch !== undefined) session.worktreeBranch = thread.worktreeBranch
  if (thread.worktreePath) session.worktreePath = thread.worktreePath
  if (thread.closedAt !== undefined) session.closedAt = thread.closedAt
  if (thread.model !== undefined) session.model = thread.model
  if (thread.lastSaid !== undefined) session.lastSaid = thread.lastSaid
  session.lastActiveAt = thread.lastActiveAt
  return session
}
