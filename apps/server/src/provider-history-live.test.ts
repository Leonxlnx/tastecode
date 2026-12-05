import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DomainEvent,
  ProviderHistorySession,
  ProviderHistorySource,
  ProviderLiveSession,
} from '@harness/contracts'
import { ProviderHistory, withOpenTurn } from './provider-history.js'
import { createProjectListProjector } from './project-list.js'
import { Store } from './store.js'

let store: Store
const histories: ProviderHistory[] = []
beforeEach(() => {
  store = new Store(':memory:')
  store.addProject(process.cwd())
})
afterEach(async () => {
  await Promise.all(histories.splice(0).map((history) => history.close()))
  store.close()
})

const session: ProviderHistorySession = {
  id: 'native',
  workspacePath: process.cwd(),
  title: 'From the terminal',
  createdAt: 1000,
  updatedAt: 2000,
  revision: '1',
}

/** What a reader gives a transcript whose last turn has no end yet: an interrupted end. */
function transcript(answer: string, status: 'completed' | 'interrupted'): DomainEvent[] {
  return [
    {
      type: 'thread.started',
      thread: {
        id: 'native',
        provider: 'claude-code',
        workspacePath: process.cwd(),
        createdAt: 1000,
      },
    },
    {
      type: 'turn.started',
      turn: { id: 'turn', threadId: 'native', status: 'running', createdAt: 1000 },
    },
    {
      type: 'item.completed',
      item: {
        id: 'answer',
        turnId: 'turn',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: answer,
        createdAt: 1001,
      },
    },
    { type: 'turn.completed', turnId: 'turn', status, completedAt: 1002 },
  ]
}

function setup() {
  let live: ProviderLiveSession[] = []
  let saved = transcript('Working on it', 'interrupted')
  const source: ProviderHistorySource = {
    list: vi.fn(async () => [session]),
    read: vi.fn(async () => saved),
    live: vi.fn(async () => live),
  }
  const hooks = { isBusy: vi.fn(() => false), changed: vi.fn(), grew: vi.fn(), log: vi.fn() }
  const history = new ProviderHistory(store, [{ provider: 'claude-code', history: source }], hooks)
  histories.push(history)
  return {
    history,
    source,
    hooks,
    setLive: (next: ProviderLiveSession[]) => (live = next),
    save: (next: DomainEvent[]) => (saved = next),
  }
}

const id = 'external:claude-code:native'
const ends = () =>
  withOpenTurn(store.history(id), undefined).flatMap(({ event }) =>
    event.type === 'turn.completed' ? [event.status] : [],
  )

describe('a chat running outside TasteCode', () => {
  it('runs while its provider says so and keeps its turn open', async () => {
    const { history, setLive } = setup()
    await history.refresh()
    expect(history.runningElsewhere(id)).toBe(false)

    setLive([{ id: 'native', fingerprint: 'a' }])
    expect(await history.pollLive()).toEqual([id])
    expect(history.runningElsewhere(id)).toBe(true)
    // The reader ended the open turn as interrupted; clients are given it without that end.
    const open = history.openTurn(id)
    expect(open).toBeDefined()
    expect(
      withOpenTurn(store.history(id), open).some(({ event }) => event.type === 'turn.completed'),
    ).toBe(false)
  })

  it('reads the transcript again as it grows when opened, and its end once the turn is over', async () => {
    const { history, source, hooks, setLive, save } = setup()
    await history.refresh()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    const reads = vi.mocked(source.read).mock.calls.length

    // Nothing new: no read.
    expect(await history.pollLive()).toEqual([])
    expect(vi.mocked(source.read).mock.calls.length).toBe(reads)

    // Saved more: announced, and read when the chat is opened.
    save(transcript('Working on it, more', 'interrupted'))
    setLive([{ id: 'native', fingerprint: 'b' }])
    expect(await history.pollLive()).toEqual([])
    expect(hooks.grew).toHaveBeenLastCalledWith([id])
    expect(vi.mocked(source.read).mock.calls.length).toBe(reads)
    expect(await history.load(id)).toBe(true)
    expect(vi.mocked(source.read).mock.calls.length).toBe(reads + 1)
    // A read no poll landed on tells no one again.
    expect(hooks.grew).toHaveBeenCalledTimes(1)
    expect(history.openTurn(id)).toBeDefined()

    save(transcript('Done', 'completed'))
    setLive([])
    expect(await history.pollLive()).toEqual([id])
    expect(history.runningElsewhere(id)).toBe(false)
    expect(history.openTurn(id)).toBeUndefined()
    expect(ends().at(-1)).toBe('completed')
    expect(hooks.grew).toHaveBeenCalledTimes(1)
  })

  it('reads a running chat nobody opens once when it starts and once when it ends', async () => {
    const { history, source, hooks, setLive, save } = setup()
    await history.refresh()
    for (let poll = 0; poll < 20; poll += 1) {
      setLive([{ id: 'native', fingerprint: String(poll) }])
      await history.pollLive()
    }
    expect(history.runningElsewhere(id)).toBe(true)
    expect(source.read).toHaveBeenCalledTimes(1)
    expect(hooks.grew).toHaveBeenCalledTimes(19)
    save(transcript('Done', 'completed'))
    setLive([])
    expect(await history.pollLive()).toEqual([id])
    expect(source.read).toHaveBeenCalledTimes(2)
    expect(ends().at(-1)).toBe('completed')
  })

  it('answers a read of a running chat after one pass while its session keeps growing', async () => {
    const { history, source, setLive } = setup()
    await history.refresh()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    const reads = vi.mocked(source.read).mock.calls.length
    // Each read takes longer than the poll gap, and the CLI saves more meanwhile.
    let writes = 0
    vi.mocked(source.read).mockImplementation(async () => {
      if (writes < 5) {
        writes += 1
        setLive([{ id: 'native', fingerprint: `w${writes}` }])
        await history.pollLive()
      }
      return transcript(`Working on it, part ${writes}`, 'interrupted')
    })
    expect(await history.load(id)).toBe(true)
    expect(source.read).toHaveBeenCalledTimes(reads + 1)
    // What was saved meanwhile is read at the next read.
    expect(await history.load(id)).toBe(true)
    expect(source.read).toHaveBeenCalledTimes(reads + 2)
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('tells the clients again after a read that a poll saw the session grow during', async () => {
    const { history, source, hooks, setLive, save } = setup()
    await history.refresh()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    vi.mocked(source.read).mockImplementationOnce(async () => {
      await held
      return transcript('Working on it, before the write', 'interrupted')
    })
    const loading = history.load(id)
    // The CLI saves more while the read is in flight; the poll tells the clients,
    // and a client's read joins the one in flight.
    save(transcript('Working on it, after the write', 'interrupted'))
    hooks.grew.mockClear()
    setLive([{ id: 'native', fingerprint: 'c' }])
    await history.pollLive()
    expect(hooks.grew).toHaveBeenCalledTimes(1)
    const joined = history.load(id)
    release()
    expect(await loading).toBe(true)
    expect(await joined).toBe(true)
    // That answer can predate the write, so the clients are told once more.
    expect(hooks.grew).toHaveBeenCalledTimes(2)
    expect(hooks.grew).toHaveBeenLastCalledWith([id])
    const reads = vi.mocked(source.read).mock.calls.length
    expect(await history.load(id)).toBe(true)
    expect(source.read).toHaveBeenCalledTimes(reads + 1)
    expect(await history.load(id)).toBe(false)
    expect(source.read).toHaveBeenCalledTimes(reads + 1)
  })

  it('reads the end of a run that ended during a read in the same load', async () => {
    const { history, source, setLive, save } = setup()
    await history.refresh()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    const reads = vi.mocked(source.read).mock.calls.length
    let polling: Promise<string[]> | undefined
    vi.mocked(source.read).mockImplementationOnce(async () => {
      // The run ends while this read is in flight.
      save(transcript('Done', 'completed'))
      setLive([])
      polling = history.pollLive()
      await vi.waitFor(() => expect(history.runningElsewhere(id)).toBe(false))
      return transcript('Working on it, more', 'interrupted')
    })
    expect(await history.load(id)).toBe(true)
    expect(await polling).toEqual([id])
    expect(source.read).toHaveBeenCalledTimes(reads + 2)
    expect(ends().at(-1)).toBe('completed')
  })

  it('retries when a fingerprint change joins an incomplete open already in flight', async () => {
    const { history, source, setLive, save } = setup()
    await history.refresh()
    await history.load(id)
    vi.mocked(source.list).mockResolvedValue([{ ...session, revision: '2' }])
    await history.refresh()
    const read = Promise.withResolvers<DomainEvent[]>()
    vi.mocked(source.read).mockReturnValueOnce(read.promise)
    const opening = history.load(id)
    setLive([{ id: 'native', fingerprint: 'b' }])
    const polling = history.pollLive()
    await vi.waitFor(() => expect(history.runningElsewhere(id)).toBe(true))
    read.reject(
      Object.assign(new Error('Incomplete transcript'), { code: 'INCOMPLETE_PROVIDER_HISTORY' }),
    )
    await Promise.all([opening, polling])

    save(transcript('Recovered', 'completed'))
    expect(await history.pollLive()).toEqual([id])
    expect(ends()).toEqual(['completed'])
  })

  it('is no outside run while TasteCode runs the turn itself', async () => {
    const { history, hooks, setLive } = setup()
    await history.refresh()
    hooks.isBusy.mockReturnValue(true)
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(false)
  })

  it('lists again once for a running session no listing had', async () => {
    const { history, source, setLive } = setup()
    setLive([{ id: 'new', fingerprint: 'a' }])
    await history.pollLive()
    await history.pollLive()
    await vi.waitFor(() => expect(source.list).toHaveBeenCalledTimes(1))
  })

  it('shows as working in the chat list, marked as running elsewhere', async () => {
    const { history, setLive } = setup()
    await history.refresh()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    const project = createProjectListProjector()
    const list = project(store.projects(), store.sidebarThreads(), store.queuedThreadIds(), {
      isTurnRunning: () => false,
      inboxStatus: () => 'idle',
      isRunningElsewhere: (threadId) => history.runningElsewhere(threadId),
      revision: () => 1,
    })
    const chat = list.projects.flatMap((entry) => entry.sessions).find((entry) => entry.id === id)
    expect(chat).toMatchObject({ running: false, status: 'working', runningElsewhere: true })
  })
})

describe('OpenCode chats', () => {
  it('link a chat TasteCode ran through OpenCode to its session instead of importing a copy', async () => {
    store.addThread({
      id: 'opencode-ses_a',
      projectPath: process.cwd(),
      provider: 'opencode',
      title: 'Local',
    })
    const { createOpenCodeHistorySource } = await import('@harness/adapter-opencode/history')
    const resolve = createOpenCodeHistorySource({ root: '/no/such/opencode' }).resolveSessionId!
    const source: ProviderHistorySource = {
      list: vi.fn(async () => [{ ...session, id: 'ses_a' }]),
      read: vi.fn(async () => []),
      resolveSessionId: resolve,
    }
    const hooks = { isBusy: vi.fn(() => false), changed: vi.fn(), log: vi.fn() }
    const history = new ProviderHistory(store, [{ provider: 'opencode', history: source }], hooks)
    histories.push(history)
    await history.refresh()
    expect(store.thread('external:opencode:ses_a')).toBeUndefined()
    expect(history.hasCopy('opencode-ses_a')).toBe(true)
  })
})

describe('providers TasteCode cannot reopen a session of', () => {
  function source(sessions: ProviderHistorySession[]): ProviderHistorySource {
    return { list: vi.fn(async () => sessions), read: vi.fn(async () => []) }
  }
  function setup(sessions: ProviderHistorySession[]) {
    const hooks = { isBusy: vi.fn(() => false), changed: vi.fn(), log: vi.fn() }
    const history = new ProviderHistory(
      store,
      [{ provider: 'antigravity', history: source(sessions), resumes: false }],
      hooks,
    )
    histories.push(history)
    return history
  }

  it('hand an imported chat to a new session when it goes on', async () => {
    await setup([{ ...session, id: 'conv-a' }]).refresh()
    expect(store.thread('external:antigravity:conv-a')).toBeDefined()
    expect(store.threadNeedsHandover('external:antigravity:conv-a')).toBe(true)
  })

  it('link a chat TasteCode ran before it knew the session, by project and start', async () => {
    store.addThread({
      id: 'antigravity-own',
      projectPath: process.cwd(),
      provider: 'antigravity',
      title: 'Mine',
    })
    const started = store.thread('antigravity-own')!.createdAt
    await setup([
      { ...session, id: 'conv-own', createdAt: started + 3000 },
      { ...session, id: 'conv-other', createdAt: started + 10 * 60_000 },
    ]).refresh()
    expect(store.thread('external:antigravity:conv-own')).toBeUndefined()
    expect(store.thread('antigravity-own')?.providerSessionId).toBe('conv-own')
    expect(store.thread('external:antigravity:conv-other')).toBeDefined()
  })

  it('link the new session an imported chat went on in to that chat', async () => {
    const history = setup([{ ...session, id: 'conv-a' }])
    await history.refresh()
    store.setProviderSessionId('external:antigravity:conv-a', 'conv-b')
    await histories.pop()!.close()
    await setup([
      { ...session, id: 'conv-a' },
      { ...session, id: 'conv-b', createdAt: session.createdAt + 60_000 },
    ]).refresh()
    expect(store.thread('external:antigravity:conv-b')).toBeUndefined()
  })
})
