import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DataOf, ProjectSessionsChange } from '@harness/contracts'
import { createProjectsStore } from './projects'
import type { Connection, ServerProject, ServerSession } from './types'

type Change = DataOf<'projects.changed'>

const chat = (id: string, extra: Partial<ServerSession> = {}): ServerSession => ({
  id,
  title: `Chat ${id}`,
  provider: 'codex',
  createdAt: 1,
  running: false,
  lastActiveAt: 1,
  ...extra,
})
const project = (path: string, sessions: ServerSession[]): ServerProject => ({
  path,
  name: path,
  pinned: false,
  createdAt: 1,
  sessions,
})

/** A server's list and a connection to it: replies wait until `answer()` when held. */
function setup(initial: ServerProject[], revision: number | undefined = 10) {
  const server = { projects: initial, revision }
  const listeners = new Map<string, (data: unknown) => void>()
  const resyncs: (() => void)[] = []
  let reads = 0
  let hold = false
  const waiting: (() => void)[] = []
  const connection = {
    request: vi.fn((method: string) => {
      expect(method).toBe('projects.list')
      reads += 1
      const snapshot = structuredClone({
        projects: server.projects,
        ...(server.revision === undefined ? {} : { revision: server.revision }),
      })
      return new Promise((resolve) => {
        if (hold) waiting.push(() => resolve(snapshot))
        else resolve(snapshot)
      })
    }),
    on: (channel: string, listener: (data: unknown) => void) => {
      listeners.set(channel, listener)
      return () => listeners.delete(channel)
    },
    onResync: (listener: () => void) => {
      resyncs.push(listener)
      return () => undefined
    },
  } as unknown as Connection
  const store = createProjectsStore(connection)
  return {
    server,
    store,
    get reads() {
      return reads
    },
    /** The server changes its list and announces it (with `sessions` unless `bare`). */
    change(projects: ServerProject[], sessions?: ProjectSessionsChange[], bare = false) {
      server.projects = projects
      if (server.revision !== undefined) server.revision += 1
      const data: Change = bare
        ? {}
        : {
            ...(server.revision === undefined ? {} : { revision: server.revision }),
            ...(sessions ? { sessions } : {}),
          }
      listeners.get('projects.changed')!(structuredClone(data))
      return data
    },
    hear(data: Change) {
      listeners.get('projects.changed')!(structuredClone(data))
    },
    resync: () => resyncs.forEach((listener) => listener()),
    hold() {
      hold = true
    },
    answer() {
      hold = false
      waiting.splice(0).forEach((resolve) => resolve())
    },
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

describe('projects store: changes the server names', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const one = project('/one', [chat('a'), chat('b'), chat('c')])
  const two = project('/two', [chat('d')])

  const kinds: [string, ServerProject[], ProjectSessionsChange[]][] = [
    [
      'a chat renamed',
      [project('/one', [chat('a'), chat('b', { title: 'New' }), chat('c')]), two],
      [{ path: '/one', update: [chat('b', { title: 'New' })] }],
    ],
    [
      'a chat pinned, unread and working',
      [
        project('/one', [
          chat('a', { pinned: true, unread: true, running: true }),
          chat('b'),
          chat('c'),
        ]),
        two,
      ],
      [{ path: '/one', update: [chat('a', { pinned: true, unread: true, running: true })] }],
    ],
    [
      'a chat archived',
      [
        project('/one', [
          chat('a'),
          chat('b', { lifecycle: { state: 'settled', settledAt: 2, reason: 'manual' } }),
          chat('c'),
        ]),
        two,
      ],
      [
        {
          path: '/one',
          update: [chat('b', { lifecycle: { state: 'settled', settledAt: 2, reason: 'manual' } })],
        },
      ],
    ],
    [
      'a new chat',
      [project('/one', [chat('n'), chat('a'), chat('b'), chat('c')]), two],
      [{ path: '/one', insert: [{ index: 0, session: chat('n') }] }],
    ],
    [
      'a chat deleted',
      [project('/one', [chat('a'), chat('c')]), two],
      [{ path: '/one', remove: ['b'] }],
    ],
    [
      'a chat moved up',
      [project('/one', [chat('c', { lastActiveAt: 9 }), chat('a'), chat('b')]), two],
      [{ path: '/one', update: [chat('c', { lastActiveAt: 9 })], order: ['c', 'a', 'b'] }],
    ],
    [
      'a chat moved to another project',
      [project('/one', [chat('a'), chat('c')]), project('/two', [chat('d'), chat('b')])],
      [
        { path: '/one', remove: ['b'] },
        { path: '/two', insert: [{ index: 1, session: chat('b') }] },
      ],
    ],
  ]

  for (const [name, after, sessions] of kinds) {
    it(`applies ${name} without reading the list`, async () => {
      const t = setup([one, two])
      await flush()
      const listener = vi.fn()
      t.store.subscribe(listener)
      t.change(after, sessions)
      await vi.advanceTimersByTimeAsync(1000)
      expect(t.reads).toBe(1)
      expect(listener).toHaveBeenCalledTimes(1)
      expect(t.store.projects()).toEqual(after)
      for (const project of after)
        for (const session of project.sessions)
          expect(t.store.session(session.id)?.project.path).toBe(project.path)
    })
  }

  it('keeps the objects of projects a change does not name', async () => {
    const t = setup([one, two])
    await flush()
    const before = t.store.projects()
    t.change(
      [project('/one', [chat('a', { title: 'x' }), chat('b'), chat('c')]), two],
      [{ path: '/one', update: [chat('a', { title: 'x' })] }],
    )
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.store.projects()[1]).toBe(before[1])
    expect(t.store.projects()[0]!.sessions[1]).toBe(before[0]!.sessions[1])
  })

  it('reads the list for a change without chats (a project changed)', async () => {
    const t = setup([one, two])
    await flush()
    const after = [{ ...one, name: 'Renamed' }, two]
    t.change(after)
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.reads).toBe(2)
    expect(t.store.projects()).toEqual(after)
  })

  it('reads the list after a gap in revisions', async () => {
    const t = setup([one, two])
    await flush()
    t.server.revision! += 1 // a change this window never heard
    const after = [project('/one', [chat('a')]), two]
    t.change(after, [{ path: '/one', remove: ['b', 'c'] }])
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.reads).toBe(2)
    expect(t.store.projects()).toEqual(after)
  })

  it('reads the list when a change does not fit the list held', async () => {
    const t = setup([one, two])
    await flush()
    const after = [project('/one', [chat('a'), chat('b'), chat('c')]), two]
    t.change(after, [{ path: '/one', remove: ['zzz'] }])
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.reads).toBe(2)
    expect(t.store.projects()).toEqual(after)
  })

  it('reads as before against a server without revisions', async () => {
    const t = setup([one, two], undefined)
    await flush()
    const after = [project('/one', [chat('a')]), two]
    t.change(after, undefined, true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.reads).toBe(2)
    expect(t.store.projects()).toEqual(after)
  })

  it('reads the list again after a reconnect, and applies changes heard during that read', async () => {
    const t = setup([one, two])
    await flush()
    t.hold()
    t.resync()
    expect(t.reads).toBe(2)
    // The read's reply is at revision 10; two changes go out before it arrives.
    const first = [project('/one', [chat('a'), chat('b')]), two]
    t.change(first, [{ path: '/one', remove: ['c'] }])
    const second = [project('/one', [chat('a')]), two]
    t.change(second, [{ path: '/one', remove: ['b'] }])
    t.answer()
    await flush()
    expect(t.reads).toBe(2)
    expect(t.store.projects()).toEqual(second)
  })

  it('skips changes heard during a read that its reply already has', async () => {
    const t = setup([one, two])
    await flush()
    t.hold()
    const after = [project('/one', [chat('a')]), two]
    // The server changed before it made the reply: the reply carries revision 11 and this list,
    // and the announcement of revision 11 arrives while the reply is still on its way.
    t.server.projects = after
    t.server.revision = 11
    void t.store.refresh()
    t.hear({ revision: 11, sessions: [{ path: '/one', remove: ['b', 'c'] }] })
    t.answer()
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.reads).toBe(2)
    expect(t.store.projects()).toEqual(after)
  })

  it('keeps a change of ours over an applied change until the server says the same', async () => {
    const t = setup([one, two])
    await flush()
    t.store.patch('a', { title: 'Mine' })
    t.change(
      [project('/one', [chat('a'), chat('b', { title: 'B' }), chat('c')]), two],
      [{ path: '/one', update: [chat('b', { title: 'B' })] }],
    )
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.store.session('a')?.session.title).toBe('Mine')
    expect(t.store.session('b')?.session.title).toBe('B')
    t.store.patch('a', { title: 'Mine' })
    t.change(
      [project('/one', [chat('a', { title: 'Mine' }), chat('b', { title: 'B' }), chat('c')]), two],
      [{ path: '/one', update: [chat('a', { title: 'Mine' })] }],
    )
    t.store.unpatch('a', 'title')
    expect(t.store.session('a')?.session.title).toBe('Mine')
  })

  it('rebuilds once for a burst of changes, on the beat a read had', async () => {
    const t = setup([one, two])
    await flush()
    const listener = vi.fn()
    t.store.subscribe(listener)
    let sessions = one.sessions
    for (let index = 0; index < 5; index += 1) {
      sessions = sessions.map((session) =>
        session.id === 'a' ? { ...session, title: `T${index}` } : session,
      )
      t.change([project('/one', sessions), two], [{ path: '/one', update: [sessions[0]!] }])
      await vi.advanceTimersByTimeAsync(40)
    }
    expect(listener).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(150)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(t.reads).toBe(1)
    expect(t.store.projects()).toEqual([project('/one', sessions), two])
  })

  it('settles local read, unpin, and unarchive patches when the server omits default fields (S057)', async () => {
    const initial = [
      project('/one', [
        chat('a', {
          unread: true,
          status: 'ready',
          pinned: true,
          lifecycle: { state: 'settled', settledAt: 2, reason: 'manual' },
          lastActiveAt: 100,
        }),
      ]),
    ]
    const t = setup(initial)
    await flush()

    // User opens the unread chat, unpins it, and unarchives it.
    t.store.patch('a', {
      unread: false,
      status: 'idle',
      pinned: false,
      lifecycle: { state: 'active', keepActive: false },
    })

    // Server sends an update omitting default fields (as project-list.ts does).
    t.change(
      [project('/one', [chat('a', { lastActiveAt: 100 })])],
      [{ path: '/one', update: [chat('a', { lastActiveAt: 100 })] }],
    )
    await vi.advanceTimersByTimeAsync(200)

    // Subsequent server states (failed, approval, working, unread, remote pin, archive) must show.
    for (const next of [
      chat('a', { status: 'failed', lastActiveAt: 100 }),
      chat('a', { status: 'approval', lastActiveAt: 100 }),
      chat('a', { status: 'working', running: true, lastActiveAt: 100 }),
      chat('a', { status: 'ready', unread: true, pinned: true, lastActiveAt: 100 }),
    ]) {
      t.change([project('/one', [next])], [{ path: '/one', update: [next] }])
      await vi.advanceTimersByTimeAsync(200)
      expect(t.store.session('a')?.session).toEqual(next)
    }
  })

  it('retires a local read patch when a newer server state skips the intermediate idle list (S057)', async () => {
    const t = setup([
      project('/one', [chat('a', { unread: true, status: 'ready', lastActiveAt: 100 })]),
    ])
    await flush()

    t.store.patch('a', { unread: false, status: 'idle' })

    // A stale in-flight list with the pre-patch state must NOT undo the local read patch.
    t.server.projects = [
      project('/one', [chat('a', { unread: true, status: 'ready', lastActiveAt: 100 })]),
    ]
    await t.store.refresh()
    expect(t.store.session('a')?.session.status).toBe('idle')
    expect(t.store.session('a')?.session.unread).toBe(false)

    // Next list jumps straight to approval (skipping idle) -> supersedes local status patch.
    t.change(
      [project('/one', [chat('a', { status: 'approval', lastActiveAt: 100 })])],
      [{ path: '/one', update: [chat('a', { status: 'approval', lastActiveAt: 100 })] }],
    )
    await vi.advanceTimersByTimeAsync(200)
    expect(t.store.session('a')?.session.status).toBe('approval')
  })

  it('retires a read patch after reconnect when a newer turn finished offline (S057)', async () => {
    const t = setup([
      project('/one', [chat('a', { unread: true, status: 'ready', lastActiveAt: 100 })]),
    ])
    await flush()

    t.store.patch('a', { unread: false, status: 'idle' })

    // Connection drops; a new turn finishes offline with newer lastActiveAt.
    t.server.projects = [
      project('/one', [chat('a', { unread: true, status: 'ready', lastActiveAt: 250 })]),
    ]
    t.resync()
    await flush()
    expect(t.store.session('a')?.session.unread).toBe(true)
    expect(t.store.session('a')?.session.status).toBe('ready')
  })

  it('settles intermediate confirmations within a burst before a later revision arrives (S057)', async () => {
    const t = setup([project('/one', [chat('a', { pinned: true })])])
    await flush()

    t.store.patch('a', { pinned: false })

    // Rev 11 confirms unpin (pinned omitted), and 20 ms later rev 12 re-pins from phone.
    t.change([project('/one', [chat('a')])], [{ path: '/one', update: [chat('a')] }])
    await vi.advanceTimersByTimeAsync(20)
    t.change(
      [project('/one', [chat('a', { pinned: true })])],
      [{ path: '/one', update: [chat('a', { pinned: true })] }],
    )
    await vi.advanceTimersByTimeAsync(200)
    expect(t.store.session('a')?.session.pinned).toBe(true)
  })
})
