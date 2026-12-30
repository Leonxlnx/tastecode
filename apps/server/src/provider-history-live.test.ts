import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
  vi.restoreAllMocks()
})

/** How long a stopped turn's process may still write before its session counts as left. */
const SETTLE_MS = 10_000

/** The service's monotonic clock, which a test moves on past the settle time of a turn's end. */
function useClock() {
  let now = performance.now()
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 1))
  return { advance: (ms: number) => (now += ms) }
}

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
  const hooks = {
    isBusy: vi.fn(() => false),
    worksInBackground: vi.fn(() => false),
    changed: vi.fn(),
    grew: vi.fn(),
    log: vi.fn(),
  }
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

describe('a saved session that is read on', () => {
  it('goes on from the mark of the last read, also after a restart', async () => {
    const { history, source } = setup()
    const reads: Array<string | undefined> = []
    let revision = 1
    source.list = async () => [{ ...session, revision: String(revision) }]
    source.readOn = async (_session, options) => {
      reads.push(options?.since)
      return options?.since
        ? { events: transcript('More of it', 'completed'), later: true, mark: 'second' }
        : { events: transcript('Working on it', 'interrupted'), mark: 'first' }
    }
    await history.refresh()
    await history.load(id)
    expect(store.providerHistoryProgress(id)?.mark).toBe('first')
    revision = 2
    await history.refresh()
    await history.load(id)
    expect(store.providerHistoryProgress(id)?.mark).toBe('second')
    expect(JSON.stringify(store.history(id))).toContain('More of it')

    revision = 3
    const again = new ProviderHistory(store, [{ provider: 'claude-code', history: source }], {
      isBusy: () => false,
      changed: () => undefined,
      log: () => undefined,
    })
    histories.push(again)
    await again.refresh()
    await again.load(id)
    expect(reads).toEqual([undefined, 'first', 'second'])
    expect(source.read).not.toHaveBeenCalled()
  })
})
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

  it('has a window that was told the end of the turn read the chat again, once', async () => {
    const { history, setLive, save } = setup()
    await history.refresh()
    await history.load(id)
    const told = store.lastSeq(id)

    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    expect(store.historyRewrittenAfter(id, told)).toBe(true)
    const again = store.lastSeq(id)
    expect(again).toBeGreaterThan(told)

    // From then on it only gets what is new.
    save(
      transcript('Working on it', 'interrupted').toSpliced(3, 0, {
        type: 'item.completed',
        item: {
          id: 'more',
          turnId: 'turn',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          text: 'More of it',
          createdAt: 1002,
        },
      }),
    )
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    await history.load(id)
    expect(store.historyRewrittenAfter(id, again)).toBe(false)
    const tail = withOpenTurn(store.history(id, again), history.openTurn(id))
    expect(tail.map(({ event }) => event.type)).toEqual(['item.completed'])
  })

  it('reads the transcript again as it grows when opened, and its end once the turn is over', async () => {
    const clock = useClock()
    const { history, source, hooks, setLive, save } = setup()
    await history.refresh()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    const reads = vi.mocked(source.read).mock.calls.length

    // Nothing new: no read.
    expect(await history.pollLive()).toEqual([])
    expect(vi.mocked(source.read).mock.calls.length).toBe(reads)

    // Saved more: announced, and read when the chat is opened.
    clock.advance(3_000)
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
    const clock = useClock()
    const { history, source, hooks, setLive, save } = setup()
    await history.refresh()
    for (let poll = 0; poll < 20; poll += 1) {
      clock.advance(3_000)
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

  it('tells the clients after a read that a poll saw the session grow during', async () => {
    const clock = useClock()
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
    // The CLI saves more while the read is in flight. A client told now would only join
    // that read, which can predate the write.
    save(transcript('Working on it, after the write', 'interrupted'))
    hooks.grew.mockClear()
    setLive([{ id: 'native', fingerprint: 'c' }])
    await history.pollLive()
    const joined = history.load(id)
    release()
    expect(await loading).toBe(true)
    expect(await joined).toBe(true)
    expect(hooks.grew).not.toHaveBeenCalled()
    // They are told by a poll after it, also when the session saved nothing more.
    clock.advance(3_000)
    await history.pollLive()
    expect(hooks.grew).toHaveBeenCalledTimes(1)
    expect(hooks.grew).toHaveBeenLastCalledWith([id])
    const reads = vi.mocked(source.read).mock.calls.length
    expect(await history.load(id)).toBe(true)
    expect(source.read).toHaveBeenCalledTimes(reads + 1)
    expect(await history.load(id)).toBe(false)
    expect(source.read).toHaveBeenCalledTimes(reads + 1)
  })

  it('lets a long chat that keeps growing rest after a read, for longer than the read took', async () => {
    const clock = useClock()
    const { history, source, hooks, setLive } = setup()
    await history.refresh()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    let part = 0
    vi.mocked(source.read).mockImplementation(async () => {
      clock.advance(5_000)
      return transcript(`Working on it, part ${(part += 1)}`, 'interrupted')
    })
    // A client that shows the chat reads it whenever it is told to; the CLI saves all the time.
    let reading: Promise<boolean> | undefined
    hooks.grew.mockImplementation(() => (reading = history.load(id, { toShow: true })))
    const from = performance.now()
    for (let poll = 0; poll < 100; poll += 1) {
      clock.advance(3_000)
      setLive([{ id: 'native', fingerprint: `w${poll}` }])
      await history.pollLive()
      await reading
    }
    const spent = part * 5_000
    expect(part).toBeGreaterThan(8)
    expect(spent / (performance.now() - from)).toBeLessThan(0.21)
  })

  /** A chat that runs elsewhere, whose reads take five seconds, right after such a read. */
  async function resting() {
    const clock = useClock()
    const chat = setup()
    await chat.history.refresh()
    chat.setLive([{ id: 'native', fingerprint: 'a' }])
    vi.mocked(chat.source.read).mockImplementation(async () => {
      clock.advance(5_000)
      return transcript('Working on it', 'interrupted')
    })
    await chat.history.pollLive()
    expect(chat.source.read).toHaveBeenCalledTimes(1)
    return { ...chat, clock }
  }

  it('shows a chat that rests as it was read last, and tells its clients after the rest', async () => {
    const { history, source, hooks, setLive, clock } = await resting()
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    // Whatever has a client ask again meanwhile, it reads nothing.
    expect(await history.load(id, { toShow: true })).toBe(false)
    clock.advance(15_000)
    await history.pollLive()
    expect(await history.load(id, { toShow: true })).toBe(false)
    expect(source.read).toHaveBeenCalledTimes(1)
    expect(hooks.grew).not.toHaveBeenCalled()
    clock.advance(6_000)
    await history.pollLive()
    expect(hooks.grew).toHaveBeenCalledTimes(1)
    await history.load(id, { toShow: true })
    expect(source.read).toHaveBeenCalledTimes(2)
  })

  it('tells the clients after the rest about what only a listing found', async () => {
    const { history, source, hooks, clock } = await resting()
    vi.mocked(source.list).mockResolvedValue([{ ...session, revision: '2' }])
    await history.refresh()
    expect(hooks.changed).toHaveBeenLastCalledWith([id])
    expect(await history.load(id, { toShow: true })).toBe(false)
    expect(source.read).toHaveBeenCalledTimes(1)
    clock.advance(21_000)
    await history.pollLive()
    expect(hooks.grew).toHaveBeenCalledTimes(1)
    await history.load(id, { toShow: true })
    expect(source.read).toHaveBeenCalledTimes(2)
  })

  it('reads a running chat once per load, also when a listing finds more meanwhile', async () => {
    const { history, source, setLive } = await resting()
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    let revision = 1
    vi.mocked(source.read).mockImplementation(async () => {
      revision += 1
      vi.mocked(source.list).mockResolvedValue([{ ...session, revision: String(revision) }])
      await history.refresh()
      return transcript(`Working on it, part ${revision}`, 'interrupted')
    })
    expect(await history.load(id)).toBe(true)
    expect(source.read).toHaveBeenCalledTimes(2)
  })

  it('reads a chat that rests at once where its rows will not do, and tells nobody', async () => {
    const { history, source, hooks, setLive, clock } = await resting()
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    await history.load(id)
    expect(source.read).toHaveBeenCalledTimes(2)
    clock.advance(60_000)
    await history.pollLive()
    expect(hooks.grew).not.toHaveBeenCalled()
  })

  it('shows the end of a run at once, however lately the chat was read', async () => {
    const { history, source, setLive } = await resting()
    vi.mocked(source.read).mockImplementation(async () => transcript('Done', 'completed'))
    setLive([])
    expect(await history.pollLive()).toEqual([id])
    expect(ends().at(-1)).toBe('completed')
    vi.mocked(source.list).mockResolvedValue([{ ...session, revision: '2' }])
    await history.refresh()
    await history.load(id, { toShow: true })
    expect(source.read).toHaveBeenCalledTimes(3)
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

  it('is no outside run once TasteCode stopped its own turn, until the session changes', async () => {
    const clock = useClock()
    const { history, hooks, setLive } = setup()
    await history.refresh()
    // TasteCode runs a turn; the provider saves it as under way and never saves its end.
    hooks.isBusy.mockReturnValue(true)
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    // Stopped in TasteCode: the session still looks the same.
    hooks.isBusy.mockReturnValue(false)
    expect(await history.pollLive()).toEqual([])
    expect(history.runningElsewhere(id)).toBe(false)
    clock.advance(SETTLE_MS)
    expect(await history.pollLive()).toEqual([])
    expect(history.runningElsewhere(id)).toBe(false)

    // Continued in the provider's own CLI: written by something other than TasteCode.
    setLive([{ id: 'native', fingerprint: 'b' }])
    expect(await history.pollLive()).toEqual([id])
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('is no outside run after a turn TasteCode ran between two polls', async () => {
    const clock = useClock()
    const { history, setLive } = setup()
    await history.refresh()
    history.ranHere([id])
    clock.advance(SETTLE_MS)
    setLive([{ id: 'native', fingerprint: 'a' }])
    expect(await history.pollLive()).toEqual([])
    expect(history.runningElsewhere(id)).toBe(false)
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('takes the fingerprint TasteCode left only from a report asked after its turn ended', async () => {
    const clock = useClock()
    const { history, source, setLive } = setup()
    await history.refresh()
    const early = Promise.withResolvers<ProviderLiveSession[]>()
    vi.mocked(source.live!).mockReturnValueOnce(early.promise)
    const polling = history.pollLive()
    // The turn ends while that report is read; its last write comes after the read.
    history.ranHere([id])
    early.resolve([{ id: 'native', fingerprint: 'a' }])
    await polling
    clock.advance(SETTLE_MS)
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(false)
    setLive([{ id: 'native', fingerprint: 'c' }])
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('is no outside run while TasteCode works on in the background after its turn', async () => {
    const clock = useClock()
    const { history, hooks, setLive } = setup()
    await history.refresh()
    hooks.worksInBackground.mockReturnValue(true)
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    setLive([{ id: 'native', fingerprint: 'b' }])
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(false)
    // The work ended where it stood; a later change is someone else's.
    hooks.worksInBackground.mockReturnValue(false)
    clock.advance(SETTLE_MS)
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(false)
    setLive([{ id: 'native', fingerprint: 'c' }])
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('counts the next run as outside once the session TasteCode left stopped running', async () => {
    const clock = useClock()
    const { history, setLive } = setup()
    await history.refresh()
    history.ranHere([id])
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    clock.advance(SETTLE_MS)
    setLive([])
    await history.pollLive()
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('waits for a stopped turn to settle before it takes the fingerprint left', async () => {
    const clock = useClock()
    const { history, setLive } = setup()
    await history.refresh()
    history.ranHere([id])
    setLive([{ id: 'native', fingerprint: 'a' }])
    await history.pollLive()
    // The stopped process writes once more before its kill lands.
    setLive([{ id: 'native', fingerprint: 'b' }])
    expect(await history.pollLive()).toEqual([])
    expect(history.runningElsewhere(id)).toBe(false)
    clock.advance(SETTLE_MS)
    expect(await history.pollLive()).toEqual([])
    expect(history.runningElsewhere(id)).toBe(false)
    // Written after that: continued elsewhere.
    setLive([{ id: 'native', fingerprint: 'c' }])
    expect(await history.pollLive()).toEqual([id])
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('counts a run as outside while a session of its provider runs outside every project', async () => {
    const clock = useClock()
    const { history, setLive } = setup()
    await history.refresh()
    history.ranHere([id])
    // A CLI works in a folder that is no TasteCode project: no listing ever has its session.
    setLive([{ id: 'stranger', fingerprint: 'x' }])
    await history.pollLive()
    await history.refresh()
    clock.advance(SETTLE_MS)
    await history.pollLive()
    // Minutes later the chat is resumed in a terminal.
    clock.advance(5 * 60_000)
    setLive([
      { id: 'stranger', fingerprint: 'x' },
      { id: 'native', fingerprint: 'a' },
    ])
    expect(await history.pollLive()).toEqual([id])
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('keeps a stopped turn through its settle time while its session shows no run yet', async () => {
    const clock = useClock()
    const { history, setLive } = setup()
    await history.refresh()
    history.ranHere([id])
    // The stopped process has not saved the turn yet.
    expect(await history.pollLive()).toEqual([])
    // It saves the prompt, then its kill lands.
    setLive([{ id: 'native', fingerprint: 'a' }])
    expect(await history.pollLive()).toEqual([])
    expect(history.runningElsewhere(id)).toBe(false)
    clock.advance(SETTLE_MS)
    await history.pollLive()
    expect(history.runningElsewhere(id)).toBe(false)
    // Written after that: continued elsewhere.
    setLive([{ id: 'native', fingerprint: 'b' }])
    expect(await history.pollLive()).toEqual([id])
    expect(history.runningElsewhere(id)).toBe(true)
  })

  it('forgets a turn no session showed for half an hour, before a CLI runs its chat', async () => {
    const clock = useClock()
    store.addThread({
      id: 'claude-own',
      projectPath: process.cwd(),
      provider: 'claude-code',
      title: 'Mine',
    })
    store.setProviderSessionId('claude-own', 'mine')
    const { history, source, setLive } = setup()
    await history.refresh()
    // A turn ended in a chat no listing has linked yet.
    history.ranHere(['claude-own'])
    await history.pollLive()
    clock.advance(31 * 60_000)
    await history.pollLive()
    // Much later the session is listed while the CLI runs it in a terminal.
    vi.mocked(source.list).mockResolvedValue([session, { ...session, id: 'mine' }])
    await history.refresh()
    setLive([{ id: 'mine', fingerprint: 'a' }])
    expect(await history.pollLive()).toEqual(['claude-own'])
    expect(history.runningElsewhere('claude-own')).toBe(true)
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

describe('a Cursor chat TasteCode ran', () => {
  const chatId = '00ac17b7-53f0-4a02-bdae-eb25c8ab52af'
  const threadId = `cursor-${chatId}`
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'cursor-live-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  /** A length-delimited protobuf field. */
  function field(number: number, bytes: Buffer): Buffer {
    const varint = (value: number) => {
      const out: number[] = []
      while (value >= 0x80) {
        out.push((value & 0x7f) | 0x80)
        value = Math.floor(value / 128)
      }
      out.push(value)
      return Buffer.from(out)
    }
    return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes])
  }

  /** The chat's store as cursor-agent writes it, just now. */
  function save(prompts: string[]) {
    const directory = path.join(root, 'folderhash', chatId)
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
    const db = new DatabaseSync(path.join(directory, 'store.db'))
    db.exec(
      'CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);',
    )
    const insert = db.prepare('INSERT OR IGNORE INTO blobs VALUES (?, ?)')
    const messages = [
      { role: 'user', content: `<user_info>\nWorkspace Path: ${process.cwd()}\n</user_info>` },
      ...prompts.map((text) => ({
        role: 'user',
        content: [{ type: 'text', text: `<user_query>\n${text}\n</user_query>` }],
      })),
    ]
    const ids = messages.map((message) => {
      const data = Buffer.from(JSON.stringify(message))
      const hash = createHash('sha256').update(data).digest()
      insert.run(hash.toString('hex'), data)
      return hash
    })
    const rootBlob = Buffer.concat(ids.map((hash) => field(1, hash)))
    const rootId = createHash('sha256').update(rootBlob).digest('hex')
    insert.run(rootId, rootBlob)
    const meta = { agentId: chatId, latestRootBlobId: rootId, name: 'New Agent', createdAt: 1000 }
    db.prepare(`INSERT INTO meta VALUES ('0', ?)`).run(
      Buffer.from(JSON.stringify(meta)).toString('hex'),
    )
    db.close()
  }

  it('is not running in Cursor after the user stopped it before Cursor answered', async () => {
    const clock = useClock()
    store.addThread({ id: threadId, projectPath: process.cwd(), provider: 'cursor', title: 'Mine' })
    const { createCursorHistorySource } = await import('@harness/adapter-cursor/history')
    const source = createCursorHistorySource({ root })
    let busy = true
    const history = new ProviderHistory(store, [{ provider: 'cursor', history: source }], {
      isBusy: () => busy,
      changed: vi.fn(),
      log: vi.fn(),
    })
    histories.push(history)
    // The turn runs in TasteCode; Cursor has saved the prompt and no reply yet.
    save(['Fix the footer'])
    await history.refresh()
    await history.pollLive()
    // Stopped: Cursor saves no end for a turn, so its store still shows it under way.
    busy = false
    await history.pollLive()
    expect(history.runningElsewhere(threadId)).toBe(false)
    clock.advance(SETTLE_MS)
    await history.pollLive()
    expect(history.runningElsewhere(threadId)).toBe(false)

    // Continued in the cursor-agent CLI.
    save(['Fix the footer', 'And the header'])
    await history.pollLive()
    expect(history.runningElsewhere(threadId)).toBe(true)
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
