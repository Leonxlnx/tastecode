import { describe, expect, it } from 'vitest'
import { channels, type ResultOf, type ThreadInboxStatus } from '@harness/contracts'
import { createProjectListProjector, type ProjectListState } from './project-list.js'
import {
  applyProjectSessionsChanges,
  createProjectListRevisions,
  diffProjectLists,
} from './project-list-changes.js'
import type { StoredProject, StoredSidebarThread } from './store.js'

type ProjectList = ResultOf<'projects.list'>

/** The store's sidebar data, replaced (never mutated) on every change, as the store does. */
function world(chats = 6) {
  let projects: StoredProject[] = [
    { path: '/one', name: 'One', pinned: false, createdAt: 1 },
    { path: '/two', name: 'Two', pinned: true, createdAt: 2 },
  ]
  let threads: StoredSidebarThread[] = Array.from({ length: chats }, (_, index) => ({
    id: `t${index}`,
    projectPath: index % 2 ? '/two' : '/one',
    provider: index % 3 ? 'codex' : 'claude-code',
    title: `Chat ${index}`,
    pinned: false,
    createdAt: index,
    lifecycle: { state: 'active', keepActive: false },
    unread: false,
    lastActiveAt: index,
  }))
  let queued: ReadonlySet<string> = new Set()
  const running = new Set<string>()
  const elsewhere = new Set<string>()
  let statusRevision = 0
  const statusChanges: { revision: number; threadId: string }[] = []
  const state: ProjectListState = {
    isTurnRunning: (id) => running.has(id),
    inboxStatus: (id, isQueued, unread): ThreadInboxStatus =>
      running.has(id) ? 'working' : isQueued ? 'queued' : unread ? 'ready' : 'idle',
    isRunningElsewhere: (id) => elsewhere.has(id),
    revision: () => statusRevision,
    changesSince: (revision) =>
      statusChanges.filter((change) => change.revision > revision).map((c) => c.threadId),
  }
  const projector = createProjectListProjector()
  const read = () => projector(projects, threads, queued, state)
  /** A fresh projector: the list a client gets when it reads, with no cache in between. */
  const fresh = (): ProjectList =>
    JSON.parse(
      JSON.stringify(createProjectListProjector()(projects, threads, queued, state)),
    ) as ProjectList
  const status = (id: string) => {
    statusRevision += 1
    statusChanges.push({ revision: statusRevision, threadId: id })
  }
  const edit = (id: string, change: Partial<StoredSidebarThread>) => {
    threads = threads.map((thread) => (thread.id === id ? { ...thread, ...change } : thread))
  }
  return {
    read,
    fresh,
    get threads() {
      return threads
    },
    get projects() {
      return projects
    },
    edit,
    add(thread: Partial<StoredSidebarThread> & { id: string }, first = true) {
      const next: StoredSidebarThread = {
        projectPath: '/one',
        provider: 'codex',
        title: thread.id,
        pinned: false,
        createdAt: 100,
        lifecycle: { state: 'active', keepActive: false },
        unread: false,
        lastActiveAt: 100,
        ...thread,
      }
      threads = first ? [next, ...threads] : [...threads, next]
    },
    remove(id: string) {
      threads = threads.filter((thread) => thread.id !== id)
    },
    /** Moves a chat to the front of the list (the store orders by recency). */
    touch(id: string, at: number) {
      const thread = threads.find((candidate) => candidate.id === id)!
      threads = [{ ...thread, lastActiveAt: at }, ...threads.filter((t) => t.id !== id)]
    },
    run(id: string, on: boolean) {
      if (on) running.add(id)
      else running.delete(id)
      status(id)
    },
    elsewhere(id: string, on: boolean) {
      if (on) elsewhere.add(id)
      else elsewhere.delete(id)
      status(id)
    },
    queue(ids: string[]) {
      queued = new Set(ids)
    },
    setProjects(next: StoredProject[]) {
      projects = next
    },
  }
}

/** A client as the interface keeps one: applies a change at the next revision, else reads. */
function client(revisions: ReturnType<typeof createProjectListRevisions>, read: () => ProjectList) {
  let list: ProjectList | undefined
  let revision: number | undefined
  let reads = 0
  const load = () => {
    const current = read()
    reads += 1
    revision = revisions.revisionOf(current)
    list = JSON.parse(JSON.stringify(current)) as ProjectList
  }
  load()
  return {
    get list() {
      return list!
    },
    get reads() {
      return reads
    },
    hear(data: unknown) {
      const change = channels['projects.changed'].parse(JSON.parse(JSON.stringify(data)))
      const applied =
        change.sessions !== undefined &&
        change.revision !== undefined &&
        revision !== undefined &&
        change.revision === revision + 1
          ? applyProjectSessionsChanges(list!, change.sessions)
          : undefined
      if (applied) {
        list = applied
        revision = change.revision
      } else load()
    },
  }
}

describe('project list changes', () => {
  const kinds: [string, (w: ReturnType<typeof world>) => void, 'patch' | 'read'][] = [
    ['a chat renamed', (w) => w.edit('t1', { title: 'Renamed' }), 'patch'],
    ['a chat pinned', (w) => w.edit('t2', { pinned: true }), 'patch'],
    [
      'a chat archived',
      (w) => w.edit('t3', { lifecycle: { state: 'settled', settledAt: 9, reason: 'manual' } }),
      'patch',
    ],
    ['a chat marked unread', (w) => w.edit('t0', { unread: true }), 'patch'],
    ['a chat starts working', (w) => w.run('t4', true), 'patch'],
    ['a chat queued', (w) => w.queue(['t5']), 'patch'],
    ['a chat working outside the app (history poll)', (w) => w.elsewhere('t1', true), 'patch'],
    ['a chat model changed', (w) => w.edit('t2', { model: 'gpt-5.5' }), 'patch'],
    ['a new chat at the top', (w) => w.add({ id: 'new' }), 'patch'],
    ['a new chat at the end', (w) => w.add({ id: 'new', projectPath: '/two' }, false), 'patch'],
    ['a chat deleted', (w) => w.remove('t3'), 'patch'],
    ['a chat closed', (w) => w.edit('t3', { closedAt: 9 }), 'patch'],
    ['a chat moved up by activity', (w) => w.touch('t4', 50), 'patch'],
    ['a chat moved to another project', (w) => w.edit('t1', { projectPath: '/one' }), 'patch'],
    [
      'a history import of many chats',
      (w) => {
        for (let index = 0; index < 40; index += 1) w.add({ id: `import-${index}` }, false)
      },
      'patch',
    ],
    [
      'a project added',
      (w) =>
        w.setProjects([
          ...w.projects,
          { path: '/three', name: 'Three', pinned: false, createdAt: 3 },
        ]),
      'read',
    ],
    [
      'a project renamed',
      (w) => w.setProjects(w.projects.map((p) => (p.path === '/one' ? { ...p, name: 'Uno' } : p))),
      'read',
    ],
    [
      'a project pinned',
      (w) => w.setProjects(w.projects.map((p) => ({ ...p, pinned: !p.pinned }))),
      'read',
    ],
    ['a project reordered', (w) => w.setProjects([...w.projects].reverse()), 'read'],
    ['a project removed', (w) => w.setProjects(w.projects.slice(1)), 'read'],
  ]

  for (const [name, change, expected] of kinds) {
    it(`follows ${name} (${expected === 'patch' ? 'applied' : 'read again'})`, () => {
      const w = world()
      const revisions = createProjectListRevisions({ read: w.read, start: 10 })
      const first = client(revisions, w.read)
      const second = client(revisions, w.read)
      change(w)
      const data = revisions.changed()
      expect(data.revision).toBe(11)
      expect(data.sessions !== undefined).toBe(expected === 'patch')
      first.hear(data)
      second.hear(data)
      expect(first.list).toEqual(w.fresh())
      expect(second.list).toEqual(first.list)
      expect(first.reads).toBe(expected === 'patch' ? 1 : 2)
    })
  }

  it('sends an empty change when nothing in the list changed', () => {
    const w = world()
    const revisions = createProjectListRevisions({ read: w.read, start: 0 })
    const c = client(revisions, w.read)
    const data = revisions.changed()
    expect(data).toEqual({ revision: 1, sessions: [] })
    c.hear(data)
    expect(c.reads).toBe(1)
  })

  it('gives a list read between a change and its announcement no revision', () => {
    const w = world()
    const revisions = createProjectListRevisions({ read: w.read, start: 0 })
    const early = client(revisions, w.read)
    w.edit('t1', { title: 'Renamed' })
    // A second window reads before the 50 ms announcement: its list is newer than revision 0.
    const late = client(revisions, w.read)
    expect(revisions.revisionOf(w.read())).toBeUndefined()
    const data = revisions.changed()
    early.hear(data)
    late.hear(data)
    expect(early.reads).toBe(1)
    expect(late.reads).toBe(2)
    expect(late.list).toEqual(w.fresh())
    expect(early.list).toEqual(late.list)
    // From then on both hold revision 1 and apply the next change.
    w.edit('t2', { title: 'Again' })
    const next = revisions.changed()
    early.hear(next)
    late.hear(next)
    expect([early.reads, late.reads]).toEqual([1, 2])
    expect(early.list).toEqual(w.fresh())
  })

  it('reads again after a missed change (a gap in revisions)', () => {
    const w = world()
    const revisions = createProjectListRevisions({ read: w.read, start: 0 })
    const c = client(revisions, w.read)
    w.edit('t1', { title: 'One' })
    revisions.changed() // lost on the way to this client
    w.edit('t2', { title: 'Two' })
    c.hear(revisions.changed())
    expect(c.reads).toBe(2)
    expect(c.list).toEqual(w.fresh())
  })

  it('sends only a revision when the changed chats are larger than the limit', () => {
    const w = world()
    const revisions = createProjectListRevisions({ read: w.read, start: 0, maxChangeBytes: 200 })
    const c = client(revisions, w.read)
    for (let index = 0; index < 10; index += 1) w.add({ id: `import-${index}` })
    const data = revisions.changed()
    expect(data).toEqual({ revision: 1 })
    c.hear(data)
    expect(c.reads).toBe(2)
    expect(c.list).toEqual(w.fresh())
  })

  it('refuses a change that does not fit the list a client holds', () => {
    const w = world()
    const list = JSON.parse(JSON.stringify(w.read())) as ProjectList
    expect(
      applyProjectSessionsChanges(list, [{ path: '/missing', remove: ['t0'] }]),
    ).toBeUndefined()
    expect(applyProjectSessionsChanges(list, [{ path: '/one', remove: ['t1'] }])).toBeUndefined()
    expect(
      applyProjectSessionsChanges(list, [
        { path: '/one', update: [{ ...list.projects[0]!.sessions[0]!, id: 'gone' }] },
      ]),
    ).toBeUndefined()
    expect(applyProjectSessionsChanges(list, [{ path: '/one', order: ['t0'] }])).toBeUndefined()
  })

  it('says a project-level change has no chat changes', () => {
    const w = world()
    const before = w.read()
    w.setProjects([...w.projects].reverse())
    expect(diffProjectLists(before, w.read())).toBeUndefined()
  })

  it('keeps two clients equal to a fresh read over 1,000 mixed changes', () => {
    const w = world(40)
    const revisions = createProjectListRevisions({ read: w.read, start: 0 })
    const clients = [client(revisions, w.read), client(revisions, w.read)]
    // A fixed sequence, so a failure replays the same way.
    let seed = 12345
    // mulberry32
    const random = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return (((t ^ (t >>> 14)) >>> 0) % 4294967296) % n
    }
    let created = 0
    let patched = 0
    for (let step = 0; step < 1000; step += 1) {
      const ids = w.threads.map((thread) => thread.id)
      const id = ids[random(ids.length)]!
      const kind = random(14)
      if (kind === 0) w.edit(id, { title: `T${step}` })
      else if (kind === 1) w.edit(id, { pinned: random(2) === 0 })
      else if (kind === 2) w.edit(id, { unread: random(2) === 0 })
      else if (kind === 3) w.run(id, random(2) === 0)
      else if (kind === 4) w.touch(id, 1000 + step)
      else if (kind === 5)
        w.add({ id: `n${(created += 1)}`, projectPath: random(2) ? '/one' : '/two' })
      else if (kind === 6 && ids.length > 10) w.remove(id)
      else if (kind === 7) w.edit(id, { closedAt: random(3) === 0 ? step : undefined })
      else if (kind === 8) w.edit(id, { projectPath: random(2) ? '/one' : '/two' })
      else if (kind === 9) w.elsewhere(id, random(2) === 0)
      else if (kind === 10)
        w.edit(id, {
          lifecycle:
            random(2) === 0
              ? { state: 'settled', settledAt: step, reason: 'manual' }
              : { state: 'active', keepActive: false },
        })
      else if (kind === 11) w.queue(random(2) ? [id] : [])
      else if (kind === 12 && random(10) === 0)
        w.setProjects(w.projects.map((p) => ({ ...p, name: `${p.name}.` })))
      else w.edit(id, { model: `m${random(3)}` })
      // Sometimes two changes go out in one announcement, as the 50 ms window joins them.
      if (random(4) === 0) continue
      const data = revisions.changed()
      if (data.sessions) patched += 1
      for (const c of clients) c.hear(data)
      const truth = w.fresh()
      for (const c of clients) expect(c.list).toEqual(truth)
    }
    expect(patched).toBeGreaterThan(600)
    expect(clients[0]!.reads).toBeLessThan(100)
  })
})
