import { setImmediate } from 'node:timers'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DomainEvent, ResultOf } from '@harness/contracts'
import { NEWEST_HISTORY_TURNS, OLDER_HISTORY_TURNS, ThreadController } from './thread-controller.js'
import { TestTransport } from './test-transport.js'
import { ComposerDraftSlots, openComposerDraftSlots } from './composer-draft-slots.js'
import { FakeDraftLocks, FakeDraftStorage } from './test-draft-storage.js'
import { emptyThread, reduce, threadItems } from './thread-store.js'
import { MAX_INACTIVE_THREAD_CHARACTERS, MAX_INACTIVE_THREAD_STATES } from './thread-state-cache.js'

const started: DomainEvent = {
  type: 'item.started',
  item: {
    id: 'item',
    turnId: 'turn',
    type: 'message',
    role: 'assistant',
    status: 'started',
    text: '',
    createdAt: 0,
  },
}
const delta: DomainEvent = { type: 'item.delta', itemId: 'item', turnId: 'turn', textDelta: 'x' }
const history = (text: string): ResultOf<'thread.history'> => ({
  events: [{ seq: 1, event: { ...started, item: { ...started.item, text } } }],
  running: false,
})
const unprotected = () => false
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ThreadController lifecycle owner', () => {
  it("shows a turn running in the provider's CLI as running there, and not once it ended", async () => {
    let elsewhere = true
    const turn: DomainEvent = {
      type: 'turn.started',
      turn: { id: 'turn', threadId: 'thread', status: 'running', createdAt: 5 },
    }
    const transport = new TestTransport(() => ({
      events: [{ seq: 1, event: turn }],
      running: false,
      ...(elsewhere ? { runningElsewhere: true } : {}),
      reset: true,
    }))
    const controller = new ThreadController(transport)
    const running = await controller.loadHistory('thread')
    expect(running!.visible).toMatchObject({ running: true, elsewhere: true })
    expect(running!.visible.activeTurn?.id).toBe('turn')
    elsewhere = false
    const ended = await controller.loadHistory('thread')
    expect(ended!.visible.running).toBe(false)
    expect(ended!.visible.elsewhere).toBeUndefined()
  })
  it('replaces a partial replay when older provider turns are discovered', async () => {
    const transport = new TestTransport(() => ({ ...history('replaced'), reset: true }))
    const controller = new ThreadController(transport)
    controller.update(
      'thread',
      reduce(emptyThread, {
        ...started,
        item: { ...started.item, id: 'stale', text: 'Old branch' },
      }),
    )
    controller.setCursor('thread', 50)
    const result = await controller.loadHistory('thread', 50)
    expect(result!.visible.items.map((item) => item.text)).toEqual(['replaced'])
  })
  it.each(['local', 'server'] as const)(
    'retries recovery after a newer %s queue revision and publishes only the fresh queue',
    async (source) => {
      const replies: Array<(value: ResultOf<'thread.queue'>) => void> = []
      const transport = new TestTransport((method) =>
        method === 'thread.history'
          ? history('saved')
          : new Promise((resolve) => replies.push(resolve)),
      )
      const controller = new ThreadController(transport)
      controller.activate('thread')
      const revision = controller.beginRecovery()
      const recovery = controller.recoverThread('thread', revision, unprotected)
      const item = { id: 'queued', text: 'next', attachments: [], createdAt: 1 }
      controller.setQueue('thread', { items: [item], canSteer: true }, source)
      replies[0]!({ items: [], canSteer: false })
      await vi.waitFor(() => expect(replies).toHaveLength(2))
      expect(controller.queue('thread')?.items).toEqual([item])
      replies[1]!({ items: [item], canSteer: true })
      expect((await recovery)?.state.items).toEqual([item])
      expect(controller.queue('thread')?.items).toEqual([item])
    },
  )

  it('batches live text in one frame and draws a turn boundary behind it', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((callback: FrameRequestCallback) => frames.push(callback)),
    )
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const controller = new ThreadController(new TestTransport())
    controller.activate('thread')
    controller.setCursor('thread', 0)
    controller.receive({ threadId: 'thread', event: started, seq: 1 }, unprotected)
    const render = vi.fn()
    controller.frames.subscribe(render)
    for (let index = 0; index < 100; index += 1)
      controller.receive({ threadId: 'thread', event: delta, seq: index + 2 }, unprotected)
    expect(frames).toHaveLength(1)
    expect(render).not.toHaveBeenCalled()
    frames[0]!(0)
    expect(render).toHaveBeenCalledOnce()
    expect(threadItems(controller.frames.getSnapshot())[0]?.text).toBe('x'.repeat(100))
    controller.receive({ threadId: 'thread', event: delta, seq: 101 }, unprotected)
    controller.receive({ threadId: 'thread', event: delta, seq: 102 }, unprotected)
    controller.receive(
      {
        threadId: 'thread',
        event: { type: 'turn.completed', turnId: 'turn', status: 'completed' },
        seq: 103,
      },
      unprotected,
    )
    // The boundary is reduced at once, behind the text that preceded it, and
    // both are drawn by the one frame the text had asked for.
    expect(threadItems(controller.snapshot('thread')!)[0]?.text).toBe('x'.repeat(101))
    expect(controller.snapshot('thread')!.running).toBe(false)
    expect(controller.cursor('thread')).toBe(103)
    expect(frames).toHaveLength(2)
    frames[1]!(0)
    expect(threadItems(controller.frames.getSnapshot())[0]?.text).toBe('x'.repeat(101))
    expect(controller.frames.getSnapshot().running).toBe(false)
    controller.suspend()
  })

  it('does not restore a removed task from a late reconnect queue reply', async () => {
    let reply!: (value: ResultOf<'thread.queue'>) => void
    const transport = new TestTransport((method) =>
      method === 'thread.history'
        ? history('saved')
        : new Promise((resolve) => {
            reply = resolve
          }),
    )
    const controller = new ThreadController(transport)
    const recovery = controller.recoverThread('thread', controller.beginRecovery(), unprotected)
    controller.forget('thread')
    reply({
      items: [{ id: 'queued', text: 'late', attachments: [], createdAt: 1 }],
      canSteer: true,
    })
    expect(await recovery).toBeUndefined()
    expect(controller.snapshot('thread')).toBeUndefined()
    expect(controller.queue('thread')).toBeUndefined()
  })

  it('releases buffered frames before superseded history reads settle', async () => {
    const replies: Array<(value: ResultOf<'thread.history'>) => void> = []
    const controller = new ThreadController(
      new TestTransport(() => new Promise((resolve) => replies.push(resolve))),
    )
    const frames: WeakRef<DomainEvent>[] = []
    const burst = () => {
      for (let i = 0; i < 100; i++) {
        const event = { ...delta }
        frames.push(new WeakRef(event))
        controller.receive({ threadId: 'thread', event }, unprotected)
      }
    }
    const first = controller.loadHistory('thread')
    burst()
    const second = controller.loadHistory('thread')
    burst()
    const current = controller.loadHistory('thread')
    replies[2]!(history('current'))
    await current

    setFlagsFromString('--expose_gc')
    const collect = runInNewContext('gc') as () => void
    setFlagsFromString('--noexpose_gc')
    await new Promise<void>((resolve) => setImmediate(resolve))
    collect()
    expect(frames.filter((ref) => ref.deref())).toHaveLength(0)
    expect(controller.isProtected('thread')).toBe(true)
    replies[1]!(history('stale'))
    replies[0]!(history('older'))
    expect(await Promise.all([first, second])).toEqual([undefined, undefined])
    expect(controller.isProtected('thread')).toBe(false)
    expect(threadItems(controller.snapshot('thread')!)[0]?.text).toBe('current')
  })

  it('replays live output exactly once and lets the newest history read own the result', async () => {
    const replies: Array<(value: ResultOf<'thread.history'>) => void> = []
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const controller = new ThreadController(
      new TestTransport(() => new Promise((resolve) => replies.push(resolve))),
    )
    controller.activate('thread')
    const old = controller.loadHistory('thread')
    const fresh = controller.loadHistory('thread')
    controller.receive({ threadId: 'thread', event: delta, seq: 2 }, unprotected)
    replies[1]!({ ...history('new'), events: [...history('new').events, { seq: 2, event: delta }] })
    await fresh
    replies[0]!(history('old'))
    expect(await old).toBeUndefined()
    expect(threadItems(controller.snapshot('thread')!)[0]?.text).toBe('newx')
    expect(controller.cursor('thread')).toBe(2)
    controller.suspend()
  })

  it('invalidates pending history and queue metadata when the task is removed', async () => {
    let reply!: (value: ResultOf<'thread.history'>) => void
    const controller = new ThreadController(
      new TestTransport(
        () =>
          new Promise((resolve) => {
            reply = resolve
          }),
      ),
    )
    controller.update('thread', emptyThread)
    controller.setCursor('thread', 8)
    controller.setQueue('thread', { items: [], canSteer: false }, 'local')
    controller.setQueue('thread', { items: [], canSteer: false }, 'server')
    controller.submit('thread', {
      id: 'send',
      text: 'unsent',
      attachments: [],
      createdAt: 1,
      kind: 'turn',
      accepted: false,
      indeterminate: true,
    })
    const load = controller.loadHistory('thread')
    controller.forget('thread')
    reply(history('late'))
    expect(await load).toBeUndefined()
    expect(controller.snapshot('thread')).toBeUndefined()
    expect(controller.cursor('thread')).toBeUndefined()
    expect(controller.queue('thread')).toBeUndefined()
    expect(controller.queueRevision('thread', 'local')).toBe(0)
    expect(controller.queueRevision('thread', 'server')).toBe(0)
    expect(controller.hasPending('thread')).toBe(false)
  })

  it('keeps pending sends until fresh history and queues resolve their outcome', () => {
    const controller = new ThreadController(new TestTransport())
    controller.submit('thread', {
      id: 'send',
      text: 'recover me',
      attachments: ['image'],
      createdAt: 1,
      kind: 'turn',
      accepted: false,
      indeterminate: true,
    })
    expect(controller.settleSubmissions('thread', [])).toEqual([])
    expect(controller.hasPending('thread')).toBe(true)
    const rejected = controller.settleSubmissions('thread', [], emptyThread)
    expect(rejected).toHaveLength(1)
    controller.editDraft('thread', { text: 'new draft' })
    controller.recoverDraft('thread', rejected[0]!)
    expect(controller.draft('thread')).toMatchObject({
      text: 'new draft\n\nrecover me',
      attachments: ['image'],
    })
    expect(controller.hasPending('thread')).toBe(false)
  })

  it('recovers into a draft with no text without a leading blank line', () => {
    const controller = new ThreadController(new TestTransport())
    controller.editDraft('thread', { text: '', attachments: ['/work/kept.png'] })
    controller.recoverDraft('thread', { text: 'recover me', attachments: ['/work/sent.png'] })
    expect(controller.draft('thread')).toMatchObject({
      text: 'recover me',
      attachments: ['/work/kept.png', '/work/sent.png'],
    })
  })

  describe('drafts at the storage quota', () => {
    const draftOf = (text: string, attachments: string[] = []) => ({
      text,
      attachments,
      resources: [],
    })
    /** Storage that refuses an entry over the quota, as localStorage does when it is full. */
    function quotaStorage(quota: number, initial: Record<string, ReturnType<typeof draftOf>>) {
      const storage = {
        stored: JSON.stringify(initial) as string | null,
        write: vi.fn((drafts: string | undefined) => {
          if (drafts !== undefined && drafts.length > quota) return false
          storage.stored = drafts ?? null
          return true
        }),
        read: () => storage.stored,
        /** A restart: a new controller loads the drafts from what is stored. */
        restart: () => new ThreadController(new TestTransport(), storage),
      }
      return storage
    }

    it('saves new drafts up to the quota and falls back for the largest new ones', () => {
      const storage = quotaStorage(1_000, {})
      const controller = new ThreadController(new TestTransport(), storage)
      controller.editDraft('small', { text: 'keep me' })
      controller.editDraft('log', { text: 'x'.repeat(5_000), attachments: ['/work/log.png'] })
      controller.editDraft('huge', { text: 'y'.repeat(10_000) })
      controller.flushDrafts()

      expect(JSON.parse(storage.stored!)).toEqual({ small: draftOf('keep me') })
      expect(controller.draft('huge').text).toHaveLength(10_000)
      expect(controller.draft('log').text).toHaveLength(5_000)

      controller.editDraft('huge', { text: '' })
      controller.editDraft('log', { text: 'short now' })
      controller.flushDrafts()
      expect(JSON.parse(storage.stored!)).toEqual({
        small: draftOf('keep me'),
        log: draftOf('short now', ['/work/log.png']),
      })
    })

    it('never reduces a saved draft to make room for another one', () => {
      const saved = draftOf('a'.repeat(800), ['/work/a.png'])
      const storage = quotaStorage(1_000, { 'new-chat:/A': saved })
      const before = storage.stored
      const controller = new ThreadController(new TestTransport(), storage)
      controller.editDraft('thread-b', { text: 'b'.repeat(500) })
      controller.flushDrafts()

      expect(storage.stored).toBe(before)
      expect(controller.draft('thread-b').text).toHaveLength(500)
      expect(storage.restart().draft('new-chat:/A')).toEqual(saved)
    })

    it('keeps the last saved text of the only draft when it grows past the quota', () => {
      const storage = quotaStorage(1_000, { thread: draftOf('saved words') })
      const before = storage.stored
      const controller = new ThreadController(new TestTransport(), storage)
      controller.editDraft('thread', { text: 'z'.repeat(5_000) })
      controller.flushDrafts()

      expect(storage.write).not.toHaveBeenCalledWith(undefined)
      expect(storage.stored).toBe(before)
      expect(controller.draft('thread').text).toHaveLength(5_000)
      expect(storage.restart().draft('thread').text).toBe('saved words')

      controller.editDraft('thread', { text: 'fits again' })
      controller.flushDrafts()
      expect(storage.restart().draft('thread').text).toBe('fits again')
    })

    it('saves nothing beside a companion value that could not be saved', () => {
      const storage = quotaStorage(1_000, { 'new-chat': draftOf('words of A') })
      const before = storage.stored
      const controller = new ThreadController(new TestTransport(), storage)
      controller.joinDraft('new-chat', 'new-chat:/A')
      let owner = false
      const companion = {
        keeps: (key: string) => key.startsWith('new-chat'),
        write: vi.fn(() => owner),
        undo: vi.fn(),
      }
      controller.saveDraftsWith(companion)
      expect(storage.stored).toBe(before)

      // The next save writes both.
      owner = true
      controller.editDraft('other', { text: 'next edit' })
      controller.flushDrafts()
      expect(JSON.parse(storage.stored!)).toEqual({
        'new-chat:/A': draftOf('words of A'),
        other: draftOf('next edit'),
      })
      expect(companion.undo).not.toHaveBeenCalled()
    })

    it('undoes a companion value when the drafts it describes cannot be saved', () => {
      const storage = quotaStorage(1_000, { 'new-chat': draftOf('words of A') })
      const before = storage.stored
      const controller = new ThreadController(new TestTransport(), storage)
      controller.editDraft('new-chat:/A', { text: 'q'.repeat(5_000) })
      const companion = { keeps: () => true, write: vi.fn(() => true), undo: vi.fn() }
      controller.saveDraftsWith(companion)
      expect(storage.stored).toBe(before)
      expect(companion.undo).toHaveBeenCalledTimes(1)
    })

    it('still saves other drafts when an oversized New chat draft cannot move with its project', () => {
      const storage = quotaStorage(1_000, {
        'new-chat': draftOf('words of A'),
        'new-chat:/B': draftOf('words of B'),
        'thread-1': draftOf('old words'),
      })
      // The project the live New chat draft belongs to, saved beside the drafts as the app does.
      let project = '/A'
      const disk = { project: '/A', previous: '/A' }
      const owner = {
        keeps: (key: string) => key === 'new-chat' || key.startsWith('new-chat:'),
        write: () => {
          disk.previous = disk.project
          disk.project = project
          return true
        },
        undo: () => {
          disk.project = disk.previous
        },
      }
      const controller = new ThreadController(new TestTransport(), storage)
      // An oversized prompt pasted into A's New chat: storage keeps A's saved words.
      controller.editDraft('new-chat', { text: 'x'.repeat(5_000) })
      controller.flushDrafts()
      // Switch to B: A's prompt waits for A, B's comes back to New chat.
      project = '/B'
      controller.joinDraft('new-chat', 'new-chat:/A')
      controller.joinDraft('new-chat:/B', 'new-chat')
      controller.saveDraftsWith(owner)
      // A small edit in an existing chat.
      controller.editDraft('thread-1', { text: 'small edit' })
      controller.flushDrafts()

      const restarted = storage.restart()
      expect(restarted.draft('thread-1').text).toBe('small edit')
      // Disk still holds the pair from before the switch.
      expect(disk.project).toBe('/A')
      expect(restarted.draft('new-chat').text).toBe('words of A')
      expect(restarted.draft('new-chat:/B').text).toBe('words of B')
      expect(restarted.draft('new-chat:/A').text).toBe('')
      // Memory keeps the moved drafts, and a save that fits writes them with B.
      expect(controller.draft('new-chat').text).toBe('words of B')
      controller.editDraft('new-chat:/A', { text: 'short again' })
      controller.flushDrafts()
      expect(disk.project).toBe('/B')
      const moved = storage.restart()
      expect(moved.draft('new-chat').text).toBe('words of B')
      expect(moved.draft('new-chat:/A').text).toBe('short again')
      expect(moved.draft('thread-1').text).toBe('small edit')
    })

    it('does not throw when storage refuses every write', () => {
      const controller = new ThreadController(new TestTransport(), {
        read: () => null,
        write: () => false,
      })
      controller.editDraft('thread', { text: 'unsaved', attachments: ['/work/a.png'] })
      expect(() => controller.flushDrafts()).not.toThrow()
      expect(controller.draft('thread').text).toBe('unsaved')
    })
  })

  it('retains bounded inactive caches and invalidates old recovery epochs', () => {
    const controller = new ThreadController(new TestTransport())
    const protectedId = 'thread-0'
    for (let index = 0; index < 20; index += 1) {
      controller.update('thread-' + index, reduce(emptyThread, started))
      controller.setCursor('thread-' + index, 1)
    }
    controller.prune((id) => id === protectedId)
    expect(controller.snapshot(protectedId)).toBeDefined()
    const retained = Array.from({ length: 20 }, (_, index) =>
      controller.snapshot('thread-' + index),
    ).filter(Boolean)
    expect(retained.length).toBeLessThanOrEqual(MAX_INACTIVE_THREAD_STATES + 1)
    const old = controller.beginRecovery()
    const next = controller.beginRecovery()
    expect(controller.isCurrentRecovery(old)).toBe(false)
    expect(controller.isCurrentRecovery(next)).toBe(true)
    controller.suspend()
    expect(controller.isCurrentRecovery(next)).toBe(false)
  })

  it('keeps the chat the column showed before the active one, whatever its size', () => {
    const controller = new ThreadController(new TestTransport())
    const left = reduce(emptyThread, {
      ...started,
      item: { ...started.item, text: 'x'.repeat(MAX_INACTIVE_THREAD_CHARACTERS + 1) },
    })
    controller.update('left', left)
    controller.setCursor('left', 1)
    controller.activate('left')
    controller.activate('now')
    controller.prune(unprotected)
    expect(controller.snapshot('left')).toBe(left)
    expect(controller.cursor('left')).toBe(1)

    // A third chat makes the one just left the kept one; the big chat is over the budget.
    controller.activate('third')
    controller.prune(unprotected)
    expect(controller.snapshot('left')).toBeUndefined()
    expect(controller.cursor('left')).toBeUndefined()
  })

  it('stops keeping a chat it forgot as the one shown before', () => {
    const controller = new ThreadController(new TestTransport())
    const left = reduce(emptyThread, {
      ...started,
      item: { ...started.item, text: 'x'.repeat(MAX_INACTIVE_THREAD_CHARACTERS + 1) },
    })
    controller.activate('left')
    controller.activate('now')
    controller.forget('left')
    // A later state under the same id (a chat opened again) is held like any other.
    controller.update('left', left)
    controller.setCursor('left', 1)
    controller.prune(unprotected)
    expect(controller.snapshot('left')).toBeUndefined()
  })

  it('keeps the chat left when a new chat shown since gets its server id', () => {
    const controller = new ThreadController(new TestTransport())
    const left = reduce(emptyThread, {
      ...started,
      item: { ...started.item, text: 'x'.repeat(MAX_INACTIVE_THREAD_CHARACTERS + 1) },
    })
    controller.update('left', left)
    controller.setCursor('left', 1)
    controller.activate('left')
    controller.activate(undefined)
    controller.activate('pending:new')
    controller.replaceId('pending:new', 'durable')
    controller.activate('durable')
    controller.prune(unprotected)
    expect(controller.previousId).toBe('left')
    expect(controller.snapshot('left')).toBe(left)
    expect(controller.cursor('left')).toBe(1)
  })

  it('keeps a new chat left before its server id arrived under that id', () => {
    const controller = new ThreadController(new TestTransport())
    const big = reduce(emptyThread, {
      ...started,
      item: { ...started.item, text: 'x'.repeat(MAX_INACTIVE_THREAD_CHARACTERS + 1) },
    })
    controller.activate('pending:new')
    controller.activate('other')
    controller.replaceId('pending:new', 'durable')
    controller.update('durable', big)
    controller.setCursor('durable', 1)
    controller.prune(unprotected)
    expect(controller.previousId).toBe('durable')
    expect(controller.snapshot('durable')).toBe(big)
  })

  it('keeps the chat of a closed column as the one just left', () => {
    const controller = new ThreadController(new TestTransport())
    const big = (text: string) =>
      reduce(emptyThread, {
        ...started,
        item: { ...started.item, id: text, text: text.repeat(MAX_INACTIVE_THREAD_CHARACTERS + 1) },
      })
    const left = big('l')
    controller.update('pinned', big('p'))
    controller.setCursor('pinned', 1)
    controller.update('left', left)
    controller.setCursor('left', 1)
    controller.activate('pinned')
    controller.activate('left')
    controller.focus(1)
    controller.activate('right')
    // Focusing a column only moves focus; the chat kept stays kept.
    controller.focus(0)
    expect(controller.previousId).toBe('pinned')
    controller.focus(1)
    controller.leave(0)
    controller.prune(unprotected)
    expect(controller.previousId).toBe('left')
    expect(controller.snapshot('left')).toBe(left)
    expect(controller.snapshot('pinned')).toBeUndefined()
  })
})

describe('history gap recovery', () => {
  it.each(['superseded', 'failed'] as const)(
    'keeps the safe replay base after a %s read',
    async (outcome) => {
      const replies: Array<{
        resolve(value: ResultOf<'thread.history'>): void
        reject(error: Error): void
      }> = []
      const transport = new TestTransport(
        () => new Promise((resolve, reject) => replies.push({ resolve, reject })),
      )
      const controller = new ThreadController(transport)
      vi.stubGlobal('requestAnimationFrame', () => 1)
      vi.stubGlobal('cancelAnimationFrame', () => {})
      controller.activate('thread')
      controller.update('thread', reduce(emptyThread, started))
      controller.setCursor('thread', 1)
      controller.markHistoriesForRecovery()
      const first = controller.loadHistory('thread', controller.cursor('thread'))
      const firstResult = first.catch(() => undefined)
      controller.receive(
        { threadId: 'thread', seq: 3, event: { ...delta, textDelta: 'B' } },
        unprotected,
      )
      controller.flush('thread')
      expect(controller.cursor('thread')).toBe(3)
      if (outcome === 'failed') {
        replies[0]!.reject(new Error('offline'))
        await firstResult
      }
      controller.markHistoriesForRecovery()
      const second = controller.loadHistory('thread', controller.cursor('thread'))
      controller.receive(
        { threadId: 'thread', seq: 5, event: { ...delta, textDelta: 'D' } },
        unprotected,
      )
      const recovered = {
        events: ['A', 'B', 'C', 'D'].map((textDelta, index) => ({
          seq: index + 2,
          event: { ...delta, textDelta },
        })),
        running: true,
      }
      replies[1]!.resolve(recovered)
      await second
      if (outcome === 'superseded') {
        replies[0]!.resolve(recovered)
        expect(await firstResult).toBeUndefined()
      }
      expect(transport.requests.map(({ params }) => params)).toEqual([
        { threadId: 'thread', afterSeq: 1 },
        { threadId: 'thread', afterSeq: 1 },
      ])
      expect(threadItems(controller.snapshot('thread')!)[0]?.text).toBe('ABCD')
      expect(controller.cursor('thread')).toBe(5)
      expect([...controller.historyRecoveryIds()]).toEqual([])
      controller.suspend()
    },
  )

  it('does not let a read started before the gap clear recovery state', async () => {
    let resolve!: (value: ResultOf<'thread.history'>) => void
    const controller = new ThreadController(
      new TestTransport(
        () =>
          new Promise((reply) => {
            resolve = reply
          }),
      ),
    )
    controller.update('thread', reduce(emptyThread, started))
    controller.setCursor('thread', 1)
    const pending = controller.loadHistory('thread', 1)
    controller.markHistoriesForRecovery()
    resolve({ events: [], running: false })
    expect(await pending).toBeUndefined()
    expect([...controller.historyRecoveryIds()]).toEqual(['thread'])
  })

  it('releases recovery bases when their cached threads are evicted or forgotten', () => {
    const controller = new ThreadController(new TestTransport())
    const count = MAX_INACTIVE_THREAD_STATES + 3
    for (let index = 0; index < count; index++) {
      controller.update(String(index), reduce(emptyThread, started))
      controller.setCursor(String(index), 1)
    }
    controller.markHistoriesForRecovery()
    controller.prune(unprotected)
    const kept = Array.from({ length: MAX_INACTIVE_THREAD_STATES }, (_, index) => String(index + 3))
    expect([...controller.historyRecoveryIds()]).toEqual(kept)
    for (const id of kept.slice(3)) controller.forget(id)
    controller.forget('3')
    controller.invalidateHistory('4')
    controller.discardSnapshot('5')
    expect([...controller.historyRecoveryIds()]).toEqual([])
  })

  it('refreshes unresolved input identity only after a successful owned replay', async () => {
    const replies: Array<{
      resolve(value: ResultOf<'thread.history'>): void
      reject(error: Error): void
    }> = []
    const controller = new ThreadController(
      new TestTransport(() => new Promise((resolve, reject) => replies.push({ resolve, reject }))),
    )
    const request = {
      id: 'input',
      turnId: 'turn',
      questions: [],
      createdAt: 1,
      autoResolutionMs: null,
    }
    controller.update('thread', reduce(emptyThread, { type: 'user_input.requested', request }))
    controller.setCursor('thread', 1)
    const failed = controller.loadHistory('thread', 1)
    replies[0]!.reject(new Error('offline'))
    await expect(failed).rejects.toThrow('offline')
    controller.receive({ threadId: 'thread', seq: 2, event: started }, unprotected)
    expect(controller.snapshot('thread')!.userInputs[0]).toBe(request)
    const stale = controller.loadHistory('thread', 2)
    controller.markHistoriesForRecovery()
    replies[1]!.resolve({ events: [], running: false })
    expect(await stale).toBeUndefined()
    expect(controller.snapshot('thread')!.userInputs[0]).toBe(request)
    const current = controller.loadHistory('thread', 2)
    replies[2]!.resolve({ events: [{ seq: 2, event: started }], running: false })
    await current
    expect(controller.snapshot('thread')!.userInputs[0]).toEqual(request)
    expect(controller.snapshot('thread')!.userInputs[0]).not.toBe(request)
    const confirmed = controller.snapshot('thread')!.userInputs[0]
    controller.receive({ threadId: 'thread', seq: 3, event: delta }, unprotected)
    controller.flush('thread')
    expect(controller.snapshot('thread')!.userInputs[0]).toBe(confirmed)
    const emptySuffix = controller.loadHistory('thread', 3)
    replies[3]!.resolve({ events: [], running: false })
    await emptySuffix
    expect(controller.snapshot('thread')!.userInputs[0]).toEqual(confirmed)
    expect(controller.snapshot('thread')!.userInputs[0]).not.toBe(confirmed)
    const resolved = controller.loadHistory('thread', 3)
    replies[4]!.resolve({
      events: [{ seq: 4, event: { type: 'user_input.resolved', id: request.id } }],
      running: false,
    })
    await resolved
    expect(controller.snapshot('thread')!.userInputs).toEqual([])
  })

  it('bounds completed tool payloads in an unseen running background thread', () => {
    const controller = new ThreadController(new TestTransport())
    controller.activate('foreground')
    const protectedState = (id: string) => controller.isProtected(id)
    controller.receive(
      {
        threadId: 'background',
        seq: 1,
        event: {
          type: 'turn.started',
          turn: { id: 'turn', threadId: 'background', status: 'running', createdAt: 1 },
        },
      },
      protectedState,
    )
    for (let index = 0; index < 300; index++) {
      controller.receive(
        {
          threadId: 'background',
          seq: index + 2,
          event: {
            type: 'item.completed',
            item: {
              id: String(index),
              turnId: 'turn',
              type: 'tool_call',
              status: 'completed',
              text: 'x'.repeat(8192),
              createdAt: index,
            },
          },
        },
        protectedState,
      )
      expect(controller.snapshot('background')!.items).toHaveLength(0)
    }
    expect(controller.snapshot('background')!.running).toBe(true)
    expect(controller.cursor('background')).toBeUndefined()
  })
})

describe('two visible columns', () => {
  const textOf = (store: ThreadController['columns'][number]) =>
    threadItems(store.getSnapshot())[0]?.text
  const stubFrames = () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((callback: FrameRequestCallback) => frames.push(callback)),
    )
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    return frames
  }

  it('streams both shown chats in full and draws them in one frame into their own columns', () => {
    const frames = stubFrames()
    const controller = new ThreadController(new TestTransport())
    controller.activate('left')
    controller.show(1, 'right')
    for (const id of ['left', 'right']) {
      controller.setCursor(id, 0)
      controller.receive({ threadId: id, event: started, seq: 1 }, unprotected)
    }
    const left = vi.fn()
    const right = vi.fn()
    controller.columns[0].subscribe(left)
    controller.columns[1].subscribe(right)
    for (let index = 0; index < 50; index += 1) {
      controller.receive({ threadId: 'left', event: delta, seq: index + 2 }, unprotected)
      controller.receive({ threadId: 'right', event: delta, seq: index + 2 }, unprotected)
    }
    expect(frames).toHaveLength(1)
    frames[0]!(0)
    expect(left).toHaveBeenCalledOnce()
    expect(right).toHaveBeenCalledOnce()
    expect(textOf(controller.columns[0])).toBe('x'.repeat(50))
    expect(textOf(controller.columns[1])).toBe('x'.repeat(50))
    controller.suspend()
  })

  it('keeps a structural event in one column from cancelling the other column’s frame', () => {
    const frames = stubFrames()
    const controller = new ThreadController(new TestTransport())
    controller.activate('left')
    controller.show(1, 'right')
    for (const id of ['left', 'right']) {
      controller.setCursor(id, 0)
      controller.receive({ threadId: id, event: started, seq: 1 }, unprotected)
    }
    controller.receive({ threadId: 'right', event: delta, seq: 2 }, unprotected)
    controller.receive({ threadId: 'left', event: delta, seq: 2 }, unprotected)
    controller.receive(
      {
        threadId: 'left',
        event: { type: 'turn.completed', turnId: 'turn', status: 'completed' },
        seq: 3,
      },
      unprotected,
    )
    expect(cancelAnimationFrame).not.toHaveBeenCalled()
    expect(frames).toHaveLength(1)
    frames[0]!(0)
    expect(textOf(controller.columns[0])).toBe('x')
    expect(textOf(controller.columns[1])).toBe('x')
    controller.suspend()
  })

  it('keeps the lighter background path for a chat no column shows', () => {
    stubFrames()
    const controller = new ThreadController(new TestTransport())
    controller.activate('left')
    controller.show(1, 'right')
    // Neither chat has a loaded history, so only a shown one keeps its text.
    for (const id of ['right', 'hidden']) {
      controller.receive({ threadId: id, event: started }, unprotected)
      controller.receive({ threadId: id, event: delta }, unprotected)
    }
    expect(controller.isVisible('right')).toBe(true)
    expect(controller.isVisible('hidden')).toBe(false)
    expect(threadItems(controller.flush('right'))[0]?.text).toBe('x')
    expect(threadItems(controller.flush('hidden'))[0]?.text).toBe('')
    controller.suspend()
  })

  it('never prunes or compacts the chat shown beside the focused one', () => {
    const controller = new ThreadController(new TestTransport())
    controller.activate('left')
    controller.show(1, 'right')
    for (let index = 0; index < 20; index += 1) {
      controller.update('thread-' + index, reduce(emptyThread, started))
      controller.setCursor('thread-' + index, 1)
    }
    const large = { ...started, item: { ...started.item, text: 'x'.repeat(512 * 1024) } }
    controller.update('right', { ...reduce(emptyThread, large), running: true })
    controller.setCursor('right', 1)
    controller.prune(unprotected)
    expect(controller.snapshot('right')).toBeDefined()
    expect(controller.compact('right', false)).toBe(false)
    expect(controller.cursor('right')).toBe(1)
    controller.show(1, undefined)
    expect(controller.compact('right', false)).toBe(true)
  })

  it('keeps no transcript in a column nobody shows, and leaves the other column as it was', () => {
    const controller = new ThreadController(new TestTransport())
    const text = (value: string) =>
      reduce(emptyThread, { ...started, item: { ...started.item, text: value } })
    controller.update('left', text('left'))
    controller.update('right', text('x'.repeat(64 * 1024)))
    controller.activate('left')
    controller.show(0, 'left')
    controller.show(1, 'right')
    const left = controller.columns[0].getSnapshot()
    const leftStructure = controller.columns[0].getStructureSnapshot()
    expect(threadItems(controller.columns[1].getStructureSnapshot())).toHaveLength(1)

    controller.show(1, undefined)
    expect(controller.columns[1].getSnapshot()).toBe(emptyThread)
    expect(controller.columns[1].getStructureSnapshot()).toBe(emptyThread)
    expect(controller.columns[0].getSnapshot()).toBe(left)
    expect(controller.columns[0].getStructureSnapshot()).toBe(leftStructure)
    expect(threadItems(left)[0]?.text).toBe('left')
  })

  it('publishes the cached state when a column starts showing a chat', () => {
    const controller = new ThreadController(new TestTransport())
    const cached = reduce(emptyThread, { ...started, item: { ...started.item, text: 'saved' } })
    controller.update('right', cached)
    controller.activate('left')
    controller.show(1, 'right')
    expect(controller.columns[1].getSnapshot()).toBe(cached)
    expect(controller.storeFor('right')).toBe(controller.columns[1])
    expect(controller.storeFor('elsewhere')).toBeUndefined()
  })

  it('moves the active chat with focus and keeps each column’s store', () => {
    const controller = new ThreadController(new TestTransport())
    controller.activate('left')
    controller.show(1, 'right')
    expect(controller.frames).toBe(controller.columns[0])
    controller.focus(1)
    expect(controller.frames).toBe(controller.columns[1])
    controller.activate('other')
    expect(controller.shown(1)).toBe('other')
    expect(controller.shown(0)).toBe('left')
    expect(controller.storeFor('left')).toBe(controller.columns[0])
  })
})

describe('paged history', () => {
  const turn = (index: number, seq: number) => ({
    seq,
    event: {
      type: 'item.completed' as const,
      item: {
        id: `answer-${index}`,
        turnId: `turn-${index}`,
        type: 'message' as const,
        role: 'assistant' as const,
        status: 'completed' as const,
        text: `Answer ${index}`,
        createdAt: index,
      },
    },
  })
  const newest = (olderCursor: string | null): ResultOf<'thread.history'> => ({
    events: [turn(2, 7), turn(3, 9)],
    running: false,
    page: { olderCursor, snapshotSeq: 9 },
  })
  const older: ResultOf<'thread.history'> = {
    events: [turn(0, 2), turn(1, 4)],
    running: false,
    page: { olderCursor: null, snapshotSeq: 9 },
  }
  const pageOf = (params: unknown) => (params as { page?: { before?: string } }).page
  const texts = (controller: ThreadController) =>
    controller.snapshot('thread')!.items.map((item) => item.text)

  it('opens with the newest turns and prepends older pages on demand', async () => {
    const transport = new TestTransport((_, params) =>
      pageOf(params)?.before === 'cursor' ? older : newest('cursor'),
    )
    const controller = new ThreadController(transport)
    await controller.loadHistory('thread')
    expect(transport.requests[0]!.params).toEqual({
      threadId: 'thread',
      page: { turnLimit: NEWEST_HISTORY_TURNS },
    })
    expect(texts(controller)).toEqual(['Answer 2', 'Answer 3'])
    expect(controller.snapshot('thread')!.olderCursor).toBe('cursor')
    expect(controller.cursor('thread')).toBe(9)
    const liveStart = controller.snapshot('thread')!.liveStart

    // Scrolling and find can ask at once; one read serves both.
    await Promise.all([
      controller.loadOlderHistory('thread'),
      controller.loadOlderHistory('thread'),
    ])
    expect(transport.requests.slice(1).map((request) => request.params)).toEqual([
      { threadId: 'thread', page: { before: 'cursor', turnLimit: OLDER_HISTORY_TURNS } },
    ])
    expect(texts(controller)).toEqual(['Answer 0', 'Answer 1', 'Answer 2', 'Answer 3'])
    expect(controller.snapshot('thread')!.olderCursor).toBeUndefined()
    // Indexes past the prepended rows still name the same live tail.
    expect(controller.snapshot('thread')!.liveStart).toBe(liveStart + 2)
    expect(controller.cursor('thread')).toBe(9)

    await controller.loadOlderHistory('thread')
    expect(transport.requests).toHaveLength(2)
  })

  it('keeps the cursor through a live catch-up read', async () => {
    const transport = new TestTransport((_, params) =>
      (params as { afterSeq?: number }).afterSeq === 9
        ? { events: [turn(4, 11)], running: false }
        : newest('cursor'),
    )
    const controller = new ThreadController(transport)
    await controller.loadHistory('thread')
    await controller.loadHistory('thread', 9)
    expect(transport.requests[1]!.params).toEqual({ threadId: 'thread', afterSeq: 9 })
    expect(texts(controller)).toEqual(['Answer 2', 'Answer 3', 'Answer 4'])
    expect(controller.snapshot('thread')!.olderCursor).toBe('cursor')
    expect(controller.cursor('thread')).toBe(11)
  })

  it('opens the whole history from a server that does not page', async () => {
    const transport = new TestTransport(() => ({
      events: [turn(0, 2), turn(1, 4)],
      running: false,
    }))
    const controller = new ThreadController(transport)
    await controller.loadHistory('thread')
    expect(controller.snapshot('thread')!.olderCursor).toBeUndefined()
    expect(controller.cursor('thread')).toBe(4)
    await controller.loadOlderHistory('thread')
    expect(transport.requests).toHaveLength(1)
  })

  it('reopens from the newest page when a restore removed the cursor turn', async () => {
    let restored = false
    const transport = new TestTransport((_, params) => {
      if (pageOf(params)?.before === 'cursor') {
        restored = true
        return { ...newest(null), events: [turn(0, 2)], reset: true }
      }
      return restored ? { ...newest(null), events: [turn(0, 2)] } : newest('cursor')
    })
    const controller = new ThreadController(transport)
    await controller.loadHistory('thread')
    await controller.loadOlderHistory('thread')
    expect(transport.requests.map((request) => pageOf(request.params))).toEqual([
      { turnLimit: NEWEST_HISTORY_TURNS },
      { before: 'cursor', turnLimit: OLDER_HISTORY_TURNS },
      { turnLimit: NEWEST_HISTORY_TURNS },
    ])
    expect(texts(controller)).toEqual(['Answer 0'])
    expect(controller.snapshot('thread')!.olderCursor).toBeUndefined()
  })

  it('drops an older page whose cursor a reload has replaced', async () => {
    let reply!: (value: ResultOf<'thread.history'>) => void
    let opens = 0
    const transport = new TestTransport((_, params) => {
      if (pageOf(params)?.before) return new Promise((resolve) => (reply = resolve))
      opens += 1
      return newest(opens === 1 ? 'first' : 'second')
    })
    const controller = new ThreadController(transport)
    await controller.loadHistory('thread')
    const read = controller.loadOlderHistory('thread')
    await controller.loadHistory('thread')
    reply(older)
    await read
    expect(texts(controller)).toEqual(['Answer 2', 'Answer 3'])
    expect(controller.snapshot('thread')!.olderCursor).toBe('second')
  })

  describe('complete history for find', () => {
    const answer = (index: number, seq: number, text: string) => {
      const entry = turn(index, seq)
      return { seq, event: { ...entry.event, item: { ...entry.event.item, text } } }
    }
    const deferred = () => {
      let reply!: (value: ResultOf<'thread.history'>) => void
      const transport = new TestTransport((_, params) => {
        const page = pageOf(params)
        if (page === undefined) return new Promise((resolve) => (reply = resolve))
        return page.before === 'cursor'
          ? { events: [turn(1, 4)], running: false, page: { olderCursor: 'top', snapshotSeq: 9 } }
          : newest('cursor')
      })
      return { transport, reply: (value: ResultOf<'thread.history'>) => reply(value) }
    }
    const complete: ResultOf<'thread.history'> = {
      events: [turn(0, 2), turn(1, 4), answer(2, 7, 'Answer 2 as replayed'), turn(3, 9)],
      running: false,
    }

    it('adds every older turn from one unpaged read and keeps the loaded rows', async () => {
      const { transport, reply } = deferred()
      const controller = new ThreadController(transport)
      await controller.loadHistory('thread')
      const liveStart = controller.snapshot('thread')!.liveStart
      const read = controller.loadCompleteHistory('thread')
      expect(transport.requests[1]!.params).toEqual({ threadId: 'thread' })

      // A row streamed while the read was out is already loaded.
      controller.receive({ threadId: 'thread', seq: 11, event: turn(4, 11).event }, () => false)
      reply(complete)
      await read

      expect(texts(controller)).toEqual([
        'Answer 0',
        'Answer 1',
        'Answer 2',
        'Answer 3',
        'Answer 4',
      ])
      expect(controller.snapshot('thread')!.olderCursor).toBeUndefined()
      expect(controller.snapshot('thread')!.liveStart).toBe(liveStart + 2)
      expect(controller.cursor('thread')).toBe(11)
      expect(transport.requests).toHaveLength(2)
    })

    it('drops a read its caller gave up on', async () => {
      const { transport, reply } = deferred()
      const controller = new ThreadController(transport)
      await controller.loadHistory('thread')
      const abort = new AbortController()
      const read = controller.loadCompleteHistory('thread', abort.signal)
      abort.abort()
      reply(complete)
      await read
      expect(texts(controller)).toEqual(['Answer 2', 'Answer 3'])
      expect(controller.snapshot('thread')!.olderCursor).toBe('cursor')
    })

    it('adds only what an older page that landed first left out', async () => {
      const { transport, reply } = deferred()
      const controller = new ThreadController(transport)
      await controller.loadHistory('thread')
      const read = controller.loadCompleteHistory('thread')
      await controller.loadOlderHistory('thread')
      expect(texts(controller)).toEqual(['Answer 1', 'Answer 2', 'Answer 3'])
      reply(complete)
      await read
      expect(texts(controller)).toEqual(['Answer 0', 'Answer 1', 'Answer 2', 'Answer 3'])
      expect(controller.snapshot('thread')!.olderCursor).toBeUndefined()
    })

    it('reopens from the newest page and fails when the history lacks the first loaded row', async () => {
      const { transport, reply } = deferred()
      const controller = new ThreadController(transport)
      await controller.loadHistory('thread')
      const read = controller.loadCompleteHistory('thread')
      reply({ events: [turn(0, 2), turn(3, 9)], running: false })
      // Nothing older was added, so find must not count the read as done.
      await expect(read).rejects.toThrow('thread history changed while reading it')
      expect(transport.requests.map((request) => pageOf(request.params))).toEqual([
        { turnLimit: NEWEST_HISTORY_TURNS },
        undefined,
        { turnLimit: NEWEST_HISTORY_TURNS },
      ])
      expect(texts(controller)).toEqual(['Answer 2', 'Answer 3'])
    })
  })

  it('drops an older page when flushing compacts its background thread', async () => {
    let reply!: (value: ResultOf<'thread.history'>) => void
    const transport = new TestTransport((_, params) =>
      pageOf(params)?.before
        ? new Promise((resolve) => (reply = resolve))
        : {
            events: [
              turn(2, 7),
              {
                seq: 8,
                event: {
                  type: 'turn.started',
                  turn: { id: 'turn-4', threadId: 'thread', status: 'running', createdAt: 4 },
                },
              },
              {
                seq: 9,
                event: {
                  type: 'item.started',
                  item: {
                    id: 'long',
                    turnId: 'turn-4',
                    type: 'message',
                    role: 'assistant',
                    status: 'started',
                    // Past the running-transcript budget a background thread may keep.
                    text: 'x'.repeat(300 * 1024),
                    createdAt: 4,
                  },
                },
              },
            ],
            running: true,
            page: { olderCursor: 'cursor', snapshotSeq: 9 },
          },
    )
    const controller = new ThreadController(transport)
    await controller.loadHistory('thread')
    controller.activate('other')
    const read = controller.loadOlderHistory('thread')
    const unprotected = () => false
    const delta = (seq: number, characters: number) =>
      controller.receive(
        {
          threadId: 'thread',
          seq,
          event: {
            type: 'item.delta',
            turnId: 'turn-4',
            itemId: 'long',
            textDelta: 'y'.repeat(characters),
          },
        },
        unprotected,
      )
    // 63 KB of streamed text is flushed by the next structural event; the
    // 2 KB after it stay buffered until the page arrives and flushes them.
    delta(10, 63 * 1024)
    controller.receive(
      {
        threadId: 'thread',
        seq: 11,
        event: {
          type: 'usage.updated',
          usage: {
            inputTokens: 1,
            cachedInputTokens: 0,
            outputTokens: 1,
            reasoningTokens: 0,
            totalTokens: 2,
          },
        },
      },
      unprotected,
    )
    delta(12, 2 * 1024)
    expect(controller.snapshot('thread')!.olderCursor).toBe('cursor')

    reply(older)
    await read
    // That flush crossed the compaction check and dropped the rows the cursor
    // pointed above, so the page has nowhere to go.
    expect(controller.snapshot('thread')!.olderCursor).toBeUndefined()
    expect(texts(controller)).not.toContain('Answer 0')
  })

  it('keeps a background thread partial when a structural event compacts it', async () => {
    const transport = new TestTransport(() => ({
      events: [
        turn(2, 7),
        {
          seq: 8,
          event: {
            type: 'turn.started',
            turn: { id: 'turn-4', threadId: 'thread', status: 'running', createdAt: 4 },
          },
        },
        {
          seq: 9,
          event: {
            type: 'item.started',
            item: {
              id: 'long',
              turnId: 'turn-4',
              type: 'message',
              role: 'assistant',
              status: 'started',
              // Past the running-transcript budget a background thread may keep.
              text: 'x'.repeat(300 * 1024),
              createdAt: 4,
            },
          },
        },
      ],
      running: true,
      page: { olderCursor: 'cursor', snapshotSeq: 9 },
    }))
    const controller = new ThreadController(transport)
    await controller.loadHistory('thread')
    controller.activate('other')
    const delta = (seq: number, characters: number) =>
      controller.receive(
        {
          threadId: 'thread',
          seq,
          event: {
            type: 'item.delta',
            turnId: 'turn-4',
            itemId: 'long',
            textDelta: 'y'.repeat(characters),
          },
        },
        unprotected,
      )
    const usage = (seq: number) =>
      controller.receive(
        {
          threadId: 'thread',
          seq,
          event: {
            type: 'usage.updated',
            usage: {
              inputTokens: 1,
              cachedInputTokens: 0,
              outputTokens: 1,
              reasoningTokens: 0,
              totalTokens: 2,
            },
          },
        },
        unprotected,
      )
    // The flush ahead of the second usage event crosses the compaction check.
    delta(10, 63 * 1024)
    usage(11)
    delta(12, 2 * 1024)
    usage(13)
    expect(controller.snapshot('thread')!.items).toEqual([])
    expect(controller.snapshot('thread')!.olderCursor).toBeUndefined()
    // The rows before the compaction are gone, so no suffix read can restore them.
    expect(controller.cursor('thread')).toBeUndefined()

    // Reopening the thread the way a selection does fetches the newest page again.
    controller.activate('thread')
    await controller.loadHistory('thread', controller.cursor('thread'))
    expect(transport.requests.at(-1)!.params).toEqual({
      threadId: 'thread',
      page: { turnLimit: NEWEST_HISTORY_TURNS },
    })
    expect(texts(controller)[0]).toBe('Answer 2')
    expect(controller.snapshot('thread')!.olderCursor).toBe('cursor')
  })
})

describe('ThreadController drafts in slots', () => {
  const LEGACY_KEY = 'harness.composerDrafts.v1'
  const ROOT = 'harness.composerDrafts.v2/'
  afterEach(() => vi.useRealTimers())
  /** A window on a profile's storage, once it knows which slots it owns. */
  async function open(storage = new FakeDraftStorage(), locks = new FakeDraftLocks()) {
    const slots = new ComposerDraftSlots({
      storage,
      locks: locks.window(),
      legacyKey: LEGACY_KEY,
      newId: () => 'w1',
    })
    const controller = new ThreadController(new TestTransport(), slots)
    controller.claimDrafts()
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    return { controller, storage, slots }
  }

  it('writes one slot for one edited draft among 50, after the usual delay', async () => {
    const { controller, storage } = await open()
    for (let index = 0; index < 50; index += 1)
      controller.editDraft(`chat-${index}`, { text: 'x'.repeat(1_000) })
    controller.flushDrafts()
    expect(storage.writes).toHaveLength(50)
    storage.writes.length = 0

    vi.useFakeTimers()
    controller.editDraft('chat-3', { text: 'typed' })
    controller.editDraft('chat-3', { text: 'typed more' })
    vi.advanceTimersByTime(299)
    expect(storage.writes).toEqual([])
    vi.advanceTimersByTime(1)
    expect(storage.writes).toEqual([`${ROOT}w1/chat-3`])
    expect(storage.slots()['w1/chat-3']).toBe('typed more')
  })

  it('restores the drafts of the last window and removes a sent one', async () => {
    const storage = new FakeDraftStorage()
    const locks = new FakeDraftLocks()
    const first = locks.window()
    const slots = new ComposerDraftSlots({
      storage,
      locks: first,
      legacyKey: LEGACY_KEY,
      newId: () => 'w0',
    })
    const before = new ThreadController(new TestTransport(), slots)
    before.claimDrafts()
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    before.editDraft('chat', { text: 'unsent' })
    before.editDraft('pending:1', { text: 'never restored' })
    before.flushDrafts()
    first.close()

    const { controller } = await open(storage, locks)
    expect(controller.draft('chat').text).toBe('unsent')
    expect(controller.draft('pending:1').text).toBe('')
    controller.forgetDraft('chat')
    controller.flushDrafts()
    expect(storage.slots()).toEqual({})
  })

  it('imports the shared key as soon as it owns its slots, without an edit', async () => {
    const storage = new FakeDraftStorage()
    storage.values.set(
      LEGACY_KEY,
      JSON.stringify({ chat: { text: 'from before', attachments: [], resources: [] } }),
    )
    const { controller } = await open(storage)
    expect(controller.draft('chat').text).toBe('from before')
    expect(storage.slots()).toEqual({ 'w1/chat': 'from before' })
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('keeps a slot’s draft when an older build wrote the same chat in the shared key', async () => {
    const storage = new FakeDraftStorage()
    const saved = (text: string) => ({ text, attachments: [], resources: [] })
    storage.values.set(
      `${ROOT}closed/new-chat`,
      JSON.stringify({ savedAt: 1, draft: saved('typed in this build') }),
    )
    storage.values.set(LEGACY_KEY, JSON.stringify({ 'new-chat': saved('typed in the older one') }))
    const { controller } = await open(storage)
    expect(controller.draft('new-chat').text).toBe('typed in this build\n\ntyped in the older one')
    expect(storage.slots()).toEqual({
      'closed/new-chat': 'typed in this build\n\ntyped in the older one',
    })
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('saves what was typed before it knew what it owns', async () => {
    const storage = new FakeDraftStorage()
    const slots = new ComposerDraftSlots({
      storage,
      locks: new FakeDraftLocks().window(),
      legacyKey: LEGACY_KEY,
      newId: () => 'w1',
    })
    const controller = new ThreadController(new TestTransport(), slots)
    controller.editDraft('chat', { text: 'typed at once' })
    // The save that could not write asks for ownership itself.
    controller.flushDrafts()
    expect(storage.writes).toEqual([])
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    expect(storage.slots()).toEqual({ 'w1/chat': 'typed at once' })
  })

  it('takes no lock and writes nothing for a controller that is built and discarded', async () => {
    const storage = new FakeDraftStorage()
    const locks = new FakeDraftLocks()
    storage.values.set(
      LEGACY_KEY,
      JSON.stringify({ chat: { text: 'from before', attachments: [], resources: [] } }),
    )
    const make = () =>
      new ThreadController(
        new TestTransport(),
        new ComposerDraftSlots({ storage, locks: locks.window(), legacyKey: LEGACY_KEY }),
      )
    // React StrictMode runs the state initializer twice and keeps one result.
    const discarded = make()
    const kept = make()
    kept.claimDrafts()
    await vi.waitFor(() => expect(storage.getItem(LEGACY_KEY)).toBeNull())
    expect(discarded.draft('chat').text).toBe('from before')
    // Its own id, and the migration lock given back.
    await vi.waitFor(() => expect(locks.held).toBe(1))
    expect(Object.values(storage.slots())).toEqual(['from before'])
  })

  it('saves a companion value and its drafts together or not at all', async () => {
    const { controller, storage } = await open()
    controller.editDraft('new-chat', { text: 'for project a' })
    controller.editDraft('chat', { text: 'saved' })
    controller.flushDrafts()
    const saved = storage.slots()
    storage.quota = storage.used + 60

    let project = 'a'
    let onDisk = 'a'
    const companion = {
      keeps: (key: string) => key.startsWith('new-chat'),
      write: vi.fn(() => {
        onDisk = project
        return true
      }),
      undo: vi.fn(() => {
        onDisk = 'a'
      }),
    }
    project = 'b'
    controller.editDraft('new-chat', { text: 'x'.repeat(1_000) })
    controller.editDraft('chat', { text: 'changed' })
    controller.saveDraftsWith(companion)
    // The pair stays as it was on disk; the other draft is saved all the same.
    expect(companion.undo).toHaveBeenCalledOnce()
    expect(onDisk).toBe('a')
    expect(storage.slots()).toEqual({ ...saved, 'w1/chat': 'changed' })

    // The next save tries the pair again.
    storage.quota = Infinity
    controller.editDraft('chat', { text: 'changed again' })
    controller.flushDrafts()
    expect(onDisk).toBe('b')
    expect(storage.slots()).toEqual({
      'w1/new-chat': 'x'.repeat(1_000),
      'w1/chat': 'changed again',
    })
    expect(companion.write).toHaveBeenCalledTimes(2)
  })

  it('leaves a companion’s drafts as stored while the companion itself cannot be saved', async () => {
    const { controller, storage } = await open()
    controller.editDraft('new-chat', { text: 'for project a' })
    controller.flushDrafts()
    controller.editDraft('new-chat', { text: 'for project b' })
    controller.editDraft('chat', { text: 'other' })
    controller.saveDraftsWith({
      keeps: (key) => key === 'new-chat',
      write: () => false,
      undo: vi.fn(),
    })
    expect(storage.slots()).toEqual({ 'w1/new-chat': 'for project a', 'w1/chat': 'other' })
  })
})

describe('ThreadController structural events', () => {
  const step = (index: number, status: 'started' | 'completed'): DomainEvent => ({
    type: status === 'started' ? 'item.started' : 'item.completed',
    item: {
      id: `tool-${index}`,
      turnId: 'turn',
      type: 'tool_call',
      status,
      text: '',
      createdAt: index,
    },
  })
  const approval: DomainEvent = {
    type: 'approval.requested',
    request: { id: 'approval', kind: 'command', createdAt: 1 },
  }
  /** Frames run only when the test says so, as in a window that is drawing. */
  function fakeFrames() {
    const frames = new Map<number, FrameRequestCallback>()
    let next = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set((next += 1), callback)
      return next
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    return {
      get waiting() {
        return frames.size
      },
      run() {
        const due = [...frames.values()]
        frames.clear()
        for (const frame of due) frame(0)
      },
    }
  }
  function shown(transport = new TestTransport()) {
    const controller = new ThreadController(transport)
    controller.activate('thread')
    controller.setCursor('thread', 0)
    const structure = vi.fn()
    controller.frames.subscribeStructure(structure)
    return { controller, structure }
  }
  afterEach(() => vi.useRealTimers())

  it('draws a burst of tool steps once per frame and keeps the state current meanwhile', () => {
    const frames = fakeFrames()
    const { controller, structure } = shown()
    let seq = 0
    for (let index = 0; index < 100; index += 1) {
      for (const status of ['started', 'completed'] as const) {
        const next = controller.receive(
          { threadId: 'thread', event: step(index, status), seq: (seq += 1) },
          unprotected,
        )
        // Reduced at once: the return value and the cached state never wait.
        expect(next).toBe(controller.snapshot('thread'))
        expect(next!.items).toHaveLength(index + 1)
      }
    }
    expect(controller.cursor('thread')).toBe(200)
    expect(structure).not.toHaveBeenCalled()
    expect(frames.waiting).toBe(1)
    frames.run()
    expect(structure).toHaveBeenCalledOnce()
    expect(controller.frames.getStructureSnapshot()).toBe(controller.snapshot('thread'))
    expect(controller.frames.getStructureSnapshot().items).toHaveLength(100)

    controller.receive({ threadId: 'thread', event: step(100, 'started'), seq: 201 }, unprotected)
    frames.run()
    expect(structure).toHaveBeenCalledTimes(2)
    controller.suspend()
  })

  it('shows an approval and the text streamed after it in the same frame, in order', () => {
    const frames = fakeFrames()
    const { controller, structure } = shown()
    controller.receive({ threadId: 'thread', event: started, seq: 1 }, unprotected)
    controller.receive({ threadId: 'thread', event: delta, seq: 2 }, unprotected)
    controller.receive({ threadId: 'thread', event: approval, seq: 3 }, unprotected)
    controller.receive({ threadId: 'thread', event: delta, seq: 4 }, unprotected)
    expect(controller.frames.getSnapshot()).toBe(emptyThread)
    expect(frames.waiting).toBe(1)
    frames.run()
    const drawn = controller.frames.getSnapshot()
    expect(drawn.approvals.map((request) => request.id)).toEqual(['approval'])
    expect(threadItems(drawn)[0]?.text).toBe('xx')
    expect(structure).toHaveBeenCalledOnce()
    controller.suspend()
  })

  it('draws the beside column in the same frame as the focused one', () => {
    const frames = fakeFrames()
    const { controller } = shown()
    controller.show(1, 'beside')
    controller.setCursor('beside', 0)
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    controller.receive({ threadId: 'beside', event: step(1, 'started'), seq: 1 }, unprotected)
    expect(frames.waiting).toBe(1)
    frames.run()
    expect(controller.columns[0].getSnapshot().items.map((item) => item.id)).toEqual(['tool-0'])
    expect(controller.columns[1].getSnapshot().items.map((item) => item.id)).toEqual(['tool-1'])
    controller.suspend()
  })

  it('draws events before the answer to a request sent after them', async () => {
    const frames = fakeFrames()
    const transport = new TestTransport(() => ({ items: [], canSteer: false }))
    const { controller, structure } = shown(transport)
    const answer = transport.request('thread.queue', { threadId: 'thread' })
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    controller.receive({ threadId: 'thread', event: approval, seq: 2 }, unprotected)
    expect(structure).not.toHaveBeenCalled()
    await answer
    // No frame ran: whoever continues after the answer reads the events it followed.
    expect(controller.frames.getStructureSnapshot().items).toHaveLength(1)
    expect(controller.frames.getStructureSnapshot().approvals).toHaveLength(1)
    expect(structure).toHaveBeenCalledOnce()
    expect(frames.waiting).toBe(0)
    controller.suspend()
  })

  it('draws pending events before an RPC answer when Web Locks provide draft slots', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { locks: new FakeDraftLocks().window() })
    vi.stubGlobal('localStorage', new FakeDraftStorage())
    const slots = openComposerDraftSlots('harness.composerDrafts.v1')
    expect(slots).toBeInstanceOf(ComposerDraftSlots)
    const frames = fakeFrames()
    const transport = new TestTransport(() => ({ items: [], canSteer: false }))
    const controller = new ThreadController(transport, slots)
    controller.show(0, 'thread')
    const answer = transport.request('thread.queue', { threadId: 'thread' })
    controller.receive({ threadId: 'thread', event: step(0, 'started') }, unprotected)
    expect(controller.columns[0].getStructureSnapshot().items).toHaveLength(0)
    await answer
    expect(controller.columns[0].getStructureSnapshot().items.map((item) => item.id)).toEqual([
      'tool-0',
    ])
    expect(frames.waiting).toBe(0)
    controller.suspend()
  })

  it('draws within 50 ms in a hidden window, which gets no frames', () => {
    vi.useFakeTimers()
    const frames = fakeFrames()
    const { controller, structure } = shown()
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    controller.receive({ threadId: 'thread', event: step(0, 'completed'), seq: 2 }, unprotected)
    vi.advanceTimersByTime(49)
    expect(structure).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(structure).toHaveBeenCalledOnce()
    expect(controller.frames.getStructureSnapshot().items[0]?.status).toBe('completed')
    // The frame the timer stood in for is dropped, and nothing is drawn twice.
    expect(frames.waiting).toBe(0)
    vi.advanceTimersByTime(1_000)
    expect(structure).toHaveBeenCalledOnce()
    controller.suspend()
  })

  it('drops the hidden-window timer once the frame has drawn', () => {
    vi.useFakeTimers()
    const frames = fakeFrames()
    const { controller, structure } = shown()
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    frames.run()
    expect(structure).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    controller.suspend()
  })

  it('gives a synchronous reader the current state on demand', () => {
    const frames = fakeFrames()
    const { controller, structure } = shown()
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    expect(controller.frames.getStructureSnapshot()).toBe(emptyThread)
    controller.drawPending()
    expect(controller.frames.getStructureSnapshot()).toBe(controller.snapshot('thread'))
    expect(structure).toHaveBeenCalledOnce()
    // Nothing is left for the frame, so none stays requested.
    expect(frames.waiting).toBe(0)
    controller.drawPending()
    expect(structure).toHaveBeenCalledOnce()
    controller.suspend()
  })

  it('keeps the frame for the streamed text of the other column when events are drawn early', () => {
    const frames = fakeFrames()
    const { controller } = shown()
    controller.show(1, 'beside')
    controller.setCursor('beside', 0)
    controller.receive({ threadId: 'beside', event: started, seq: 1 }, unprotected)
    frames.run()
    controller.receive({ threadId: 'beside', event: delta, seq: 2 }, unprotected)
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    controller.drawPending()
    expect(controller.columns[0].getSnapshot().items).toHaveLength(1)
    expect(threadItems(controller.columns[1].getSnapshot())[0]?.text).toBe('')
    expect(frames.waiting).toBe(1)
    frames.run()
    expect(threadItems(controller.columns[1].getSnapshot())[0]?.text).toBe('x')
    controller.suspend()
  })

  it('never draws over a column that was blanked or redrawn after the event', () => {
    const frames = fakeFrames()
    const { controller } = shown()
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    // App blanks the focused column, as it does when the chat is left.
    controller.frames.publish(emptyThread)
    frames.run()
    expect(controller.frames.getSnapshot()).toBe(emptyThread)

    // An event after the blanking is drawn as before.
    controller.receive({ threadId: 'thread', event: step(1, 'started'), seq: 2 }, unprotected)
    frames.run()
    expect(controller.frames.getSnapshot().items).toHaveLength(2)
    controller.suspend()
  })

  it('draws what a column owes before the column shows another chat', () => {
    const frames = fakeFrames()
    const { controller, structure } = shown()
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    controller.activate('other')
    expect(structure).toHaveBeenCalledOnce()
    expect(controller.frames.getSnapshot().items.map((item) => item.id)).toEqual(['tool-0'])
    frames.run()
    // The frame has nothing left: it must not draw the old chat again, nor an empty new one.
    expect(structure).toHaveBeenCalledOnce()
    expect(controller.frames.getSnapshot().items.map((item) => item.id)).toEqual(['tool-0'])
    controller.suspend()
  })

  it('draws a forgotten chat as it was, not as an empty one', () => {
    const frames = fakeFrames()
    const { controller } = shown()
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    controller.forget('thread')
    frames.run()
    expect(controller.frames.getSnapshot().items.map((item) => item.id)).toEqual(['tool-0'])
  })

  it('draws the other column when a listener of the first one throws', () => {
    const frames = fakeFrames()
    const { controller } = shown()
    controller.show(1, 'beside')
    controller.setCursor('beside', 0)
    controller.columns[0].subscribe(() => {
      throw new Error('listener failed')
    })
    controller.receive({ threadId: 'thread', event: step(0, 'started'), seq: 1 }, unprotected)
    controller.receive({ threadId: 'beside', event: step(1, 'started'), seq: 1 }, unprotected)
    expect(() => frames.run()).toThrow('listener failed')
    expect(controller.columns[1].getSnapshot().items.map((item) => item.id)).toEqual(['tool-1'])
    controller.suspend()
  })

  it('leaves a hidden chat undrawn and unscheduled', () => {
    const frames = fakeFrames()
    const { controller, structure } = shown()
    controller.receive({ threadId: 'hidden', event: step(0, 'started') }, unprotected)
    expect(frames.waiting).toBe(0)
    expect(structure).not.toHaveBeenCalled()
    expect(controller.snapshot('hidden')!.items).toHaveLength(1)
  })
})
