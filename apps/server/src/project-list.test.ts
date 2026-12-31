import { describe, expect, it } from 'vitest'
import type { ThreadInboxStatus } from '@harness/contracts'
import { createProjectListProjector, type ProjectListState } from './project-list.js'
import type { StoredProject, StoredSidebarThread } from './store.js'

const projects: StoredProject[] = [
  { path: '/one', name: 'One', pinned: false, createdAt: 1 },
  { path: '/two', name: 'Two', pinned: true, createdAt: 2 },
]
const threads: StoredSidebarThread[] = [
  {
    id: 'a',
    projectPath: '/one',
    provider: 'codex',
    title: 'A',
    pinned: false,
    createdAt: 2,
    lifecycle: { state: 'active', keepActive: false },
    unread: false,
    lastActiveAt: 5,
  },
  {
    id: 'b',
    projectPath: '/two',
    provider: 'claude-code',
    title: 'B',
    pinned: true,
    createdAt: 1,
    lifecycle: { state: 'settled', settledAt: 3, reason: 'manual' },
    unread: true,
    lastActiveAt: 3,
  },
]

describe('projects.list projector', () => {
  it('marks only the folders made for chats without a project', () => {
    const project = createProjectListProjector({ isChatFolder: (path) => path === '/two' })
    const result = project(projects, threads, new Set(), {
      isTurnRunning: () => false,
      inboxStatus: () => 'idle',
      revision: () => 0,
    })
    expect(result.projects.map(({ path, chat }) => ({ path, chat }))).toEqual([
      { path: '/one', chat: undefined },
      { path: '/two', chat: true },
    ])
  })

  it('names the folder an isolated chat works in, and only for that chat', () => {
    const project = createProjectListProjector()
    const isolated: StoredSidebarThread[] = [
      { ...threads[0]!, worktreeBranch: 'harness/a', worktreePath: '/checkouts/a/one' },
      threads[1]!,
    ]
    const result = project(projects, isolated, new Set(), {
      isTurnRunning: () => false,
      inboxStatus: () => 'idle',
      revision: () => 0,
    })
    expect(result.projects[0]?.sessions[0]).toMatchObject({
      worktreeBranch: 'harness/a',
      worktreePath: '/checkouts/a/one',
    })
    expect(result.projects[1]?.sessions[0]).not.toHaveProperty('worktreePath')
  })

  it('marks a project whose folder is gone, and clears it when the folder is back', () => {
    const project = createProjectListProjector()
    let missing: ReadonlySet<string> = new Set()
    const state: ProjectListState = {
      isTurnRunning: () => false,
      inboxStatus: () => 'idle',
      revision: () => 0,
      missingFolders: () => missing,
    }
    const before = project(projects, threads, new Set(), state)
    expect(before.projects.map((one) => one.missing)).toEqual([undefined, undefined])
    // The same set keeps the same list.
    expect(project(projects, threads, new Set(), state)).toBe(before)

    missing = new Set(['/two'])
    const gone = project(projects, threads, new Set(), state)
    expect(gone.projects.map((one) => one.missing)).toEqual([undefined, true])
    // Only the changed project is a new row.
    expect(gone.projects[0]).toBe(before.projects[0])
    expect(gone.projects[1]).not.toBe(before.projects[1])

    missing = new Set()
    const back = project(projects, threads, new Set(), state)
    expect(back.projects[1]).not.toHaveProperty('missing')
  })

  it('keeps distinct API connections in the project session response', () => {
    const project = createProjectListProjector()
    const apiThreads: StoredSidebarThread[] = ['first', 'second'].map((connectionId) => ({
      ...threads[0]!,
      id: connectionId,
      provider: 'api',
      connectionId,
    }))
    const result = project(projects, apiThreads, new Set(), {
      isTurnRunning: () => false,
      inboxStatus: () => 'idle',
      revision: () => 0,
    })
    expect(result.projects[0]?.sessions.map((session) => session.connectionId)).toEqual([
      'first',
      'second',
    ])
  })

  it('sends what a chat’s agent said last, and nothing for one that said nothing', () => {
    const project = createProjectListProjector()
    const spoken = threads.map((thread) =>
      thread.id === 'a' ? { ...thread, lastSaid: 'All tests pass.' } : thread,
    )
    const result = project(projects, spoken, new Set(), {
      isTurnRunning: () => false,
      inboxStatus: () => 'idle',
      revision: () => 0,
    })
    expect(result.projects[0]?.sessions[0]?.lastSaid).toBe('All tests pass.')
    expect(result.projects[1]?.sessions[0]).not.toHaveProperty('lastSaid')
  })

  it('omits renderer defaults but keeps non-default sidebar state', () => {
    const project = createProjectListProjector()
    const result = project(projects, threads, new Set(), {
      isTurnRunning: () => false,
      inboxStatus: (threadId) => (threadId === 'b' ? 'ready' : 'idle'),
      revision: () => 0,
    })

    expect(result.projects[0]?.sessions[0]).toEqual({
      id: 'a',
      title: 'A',
      provider: 'codex',
      createdAt: 2,
      running: false,
      lastActiveAt: 5,
    })
    expect(result.projects[1]?.sessions[0]).toMatchObject({
      pinned: true,
      status: 'ready',
      unread: true,
      lifecycle: { state: 'settled', settledAt: 3, reason: 'manual' },
    })

    const verbose = createProjectListProjector({ includeDefaults: true })(
      projects,
      threads,
      new Set(),
      {
        isTurnRunning: () => false,
        inboxStatus: (threadId) => (threadId === 'b' ? 'ready' : 'idle'),
        revision: () => 0,
      },
    )
    expect(verbose.projects[0]?.sessions[0]).toMatchObject({
      pinned: false,
      status: 'idle',
      unread: false,
      lifecycle: { state: 'active', keepActive: false },
    })
  })

  it('lists a chat at rest whose last turn was cut by the app closing as stopped, and keeps it current', () => {
    let stopped = new Set(['a', 'b'])
    let revision = 0
    let running = new Set<string>()
    const state: ProjectListState = {
      isTurnRunning: (threadId) => running.has(threadId),
      inboxStatus: (threadId) =>
        running.has(threadId) ? 'working' : threadId === 'b' ? 'ready' : 'idle',
      isStopped: (threadId) => stopped.has(threadId),
      revision: () => revision,
      changesSince: () => ['a', 'b'],
    }
    const project = createProjectListProjector()
    const first = project(projects, threads, new Set(), state)
    expect(first.projects[0]?.sessions[0]?.stopped).toBe(true)
    // Unread too (the restart marks it so): still stopped, the server's status unchanged.
    expect(first.projects[1]?.sessions[0]).toMatchObject({ status: 'ready', stopped: true })

    // A new turn runs in A: working, not stopped. One ends in B: no longer stopped.
    running = new Set(['a'])
    stopped = new Set(['a'])
    revision = 1
    const next = project(projects, threads, new Set(), state)
    expect(next.projects[0]?.sessions[0]).toMatchObject({ status: 'working', running: true })
    expect(next.projects[0]?.sessions[0]?.stopped).toBeUndefined()
    expect(next.projects[1]?.sessions[0]?.stopped).toBeUndefined()
  })

  it('tells what a chat goes on with, what of it was lost and who writes beside it, and keeps it current', () => {
    const project = createProjectListProjector()
    let revision = 0
    let state: Partial<ProjectListState> = {}
    const row = () =>
      project(projects, threads, new Set(), {
        isTurnRunning: () => false,
        inboxStatus: () => 'idle',
        ...state,
        revision: () => revision,
        changesSince: () => ['a'],
      }).projects.flatMap(({ sessions }) => sessions)
    const [plain] = row()
    expect(plain).not.toHaveProperty('background')
    const background = { agents: 1, commands: 0, since: 5 }
    const lostBackground = { count: 1, names: ['pnpm test'] }
    revision += 1
    state = {
      background: (id) => (id === 'a' ? background : undefined),
      lostBackground: (id) => (id === 'a' ? lostBackground : undefined),
      goesOnSoon: (id) => id === 'a',
      writingBeside: (id) => (id === 'a' ? ['b'] : undefined),
    }
    const [told, other] = row()
    expect(told).toMatchObject({
      id: 'a',
      background,
      lostBackground,
      writingBeside: ['b'],
      goesOnSoon: true,
    })
    expect(other).not.toHaveProperty('goesOnSoon')
    expect(other).not.toHaveProperty('background')
    revision += 1
    state = {}
    expect(row()[0]).toEqual(plain)
  })

  it('leaves out closed chats unless they still own a checkout', () => {
    const closing = [
      ...threads,
      { ...threads[0]!, id: 'archived', closedAt: 5 },
      { ...threads[0]!, id: 'isolated', closedAt: 6, worktreeBranch: 'tastecode/isolated' },
    ]
    const result = createProjectListProjector()(projects, closing, new Set(), {
      isTurnRunning: () => false,
      inboxStatus: () => 'idle',
      revision: () => 0,
    })

    expect(result.projects[0]?.sessions.map((session) => session.id)).toEqual(['a', 'isolated'])
    expect(result.projects[0]?.sessions[1]).toMatchObject({
      closedAt: 6,
      worktreeBranch: 'tastecode/isolated',
    })
  })

  it('reuses unchanged rows and replaces only changed status or metadata', () => {
    const statuses = new Map<string, ThreadInboxStatus>([
      ['a', 'idle'],
      ['b', 'ready'],
    ])
    const running = new Set<string>()
    let revision = 0
    let stateReads = 0
    const state: ProjectListState = {
      isTurnRunning: (threadId) => {
        stateReads += 1
        return running.has(threadId)
      },
      inboxStatus: (threadId, queued) => {
        stateReads += 1
        return queued ? 'queued' : (statuses.get(threadId) ?? 'idle')
      },
      revision: () => revision,
    }
    const queuedThreadIds = new Set<string>()
    const project = createProjectListProjector()
    const first = project(projects, threads, queuedThreadIds, state)
    const readsAfterFirst = stateReads
    const unchanged = project(projects, threads, queuedThreadIds, state)
    expect(unchanged).toBe(first)
    expect(stateReads).toBe(readsAfterFirst)

    running.add('a')
    statuses.set('a', 'working')
    revision += 1
    const active = project(projects, threads, new Set(), state)
    expect(active).not.toBe(first)
    expect(active.projects[0]?.sessions[0]).toMatchObject({ running: true, status: 'working' })
    expect(active.projects[1]).toBe(first.projects[1])

    const renamedThreads = [{ ...threads[0]!, title: 'Renamed' }, threads[1]!]
    const renamed = project(projects, renamedThreads, new Set(['b']), state)
    expect(renamed.projects[0]?.sessions[0]?.title).toBe('Renamed')
    expect(renamed.projects[1]?.sessions[0]?.status).toBe('queued')
  })

  it('reads only the rows named by an in-memory status change', () => {
    const statuses = new Map<string, ThreadInboxStatus>([
      ['a', 'idle'],
      ['b', 'ready'],
    ])
    const running = new Set<string>()
    const queuedThreadIds = new Set<string>()
    let revision = 0
    let changes: readonly string[] = []
    let stateReads = 0
    const state: ProjectListState = {
      isTurnRunning: (threadId) => {
        stateReads += 1
        return running.has(threadId)
      },
      inboxStatus: (threadId) => {
        stateReads += 1
        return statuses.get(threadId) ?? 'idle'
      },
      revision: () => revision,
      changesSince: (previousRevision) => (previousRevision < revision ? changes : []),
    }
    const project = createProjectListProjector()
    const first = project(projects, threads, queuedThreadIds, state)
    const readsAfterFirst = stateReads

    running.add('a')
    statuses.set('a', 'working')
    changes = ['a']
    revision += 1
    const active = project(projects, threads, queuedThreadIds, state)

    expect(stateReads - readsAfterFirst).toBe(2)
    expect(active.projects[0]?.sessions[0]).toMatchObject({ running: true, status: 'working' })
    expect(active.projects[1]).toBe(first.projects[1])

    changes = ['side-chat-thread']
    revision += 1
    const sideChatOnly = project(projects, threads, queuedThreadIds, state)
    expect(sideChatOnly).toBe(active)
    expect(stateReads - readsAfterFirst).toBe(2)
  })
})
