import type { ChatPart, ChatSetup, ChatSummary } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { DomainEvent, QueuedTurn } from '../core/dev'
import type { Kept } from '../core/types'
import {
  OUTBOX_KEY,
  compactPartsForStorage,
  createPendingQueue,
  keptOutbox,
  planOutboxRecovery,
  reconcileThreadEntries,
  serverOwnsSubmission,
  type OutboxEntry,
} from './outbox'

function memoryKept(limitBytes?: number): Kept & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => {
      if (limitBytes !== undefined && value.length > limitBytes) {
        throw new Error('QuotaExceededError')
      }
      all.set(key, value)
    },
  }
}

const setup: ChatSetup = { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'ask' }

const summary = (id: string, over: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  title: 'New work',
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 100,
  updated: 200,
  state: 'running',
  unread: false,
  ...over,
})

const entry = (id: string, over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  id,
  chat: 'th-1',
  thread: 'th-1',
  parts: [{ text: `message ${id}` }],
  setup,
  at: 1000,
  ...over,
})

describe('keptOutbox persistence (S024 / S026 / S034)', () => {
  it('persists unsent messages with start options (where, from, account) across restarts', () => {
    const kept = memoryKept()
    const first = keptOutbox(kept)
    first.keep(
      entry('local:1', {
        chat: 'ui-1',
        thread: undefined,
        parts: [{ text: 'Start isolated' }, { file: { name: 'a.ts', path: 'E:/work/app/a.ts' } }],
        start: {
          summary: summary('ui-1'),
          where: { isolate: true, base: 'feat/outbox' },
          from: 'th-prev',
          account: 'work',
        },
      }),
    )

    const second = keptOutbox(kept)
    expect(second.all()).toEqual([
      {
        id: 'local:1',
        chat: 'ui-1',
        parts: [{ text: 'Start isolated' }, { file: { name: 'a.ts', path: 'E:/work/app/a.ts' } }],
        setup,
        at: 1000,
        start: {
          summary: summary('ui-1'),
          where: { isolate: true, base: 'feat/outbox' },
          from: 'th-prev',
          account: 'work',
        },
      },
    ])
  })

  it('transitions unstarted entries to thread-owned on attachThread and records markAsked', () => {
    const kept = memoryKept()
    const box = keptOutbox(kept)
    box.keep(
      entry('local:1', {
        chat: 'ui-1',
        thread: undefined,
        start: { summary: summary('ui-1'), where: { isolate: true } },
      }),
    )
    box.keep(entry('local:2', { chat: 'ui-1', thread: undefined }))
    box.retitle('ui-1', 'Custom title')
    expect(box.forChat('ui-1')[0]?.start?.summary.title).toBe('Custom title')

    box.attachThread('ui-1', 'th-new')
    box.markAsked('local:1')

    const reloaded = keptOutbox(kept).forChat('ui-1')
    expect(reloaded).toEqual([
      expect.objectContaining({ id: 'local:1', chat: 'ui-1', thread: 'th-new', asked: true }),
      expect.objectContaining({ id: 'local:2', chat: 'ui-1', thread: 'th-new' }),
    ])
    expect(reloaded[0]).not.toHaveProperty('start')
    expect(reloaded[1]).not.toHaveProperty('asked')
  })

  it('reorders a chat’s entries without disturbing other chats and forgets cleanly', () => {
    const kept = memoryKept()
    const box = keptOutbox(kept)
    box.keep(entry('local:a1', { chat: 'th-a', thread: 'th-a' }))
    box.keep(entry('local:b1', { chat: 'th-b', thread: 'th-b' }))
    box.keep(entry('local:a2', { chat: 'th-a', thread: 'th-a' }))
    box.keep(entry('local:a3', { chat: 'th-a', thread: 'th-a' }))

    box.reorder('th-a', ['local:a3', 'local:a1', 'local:a2'])
    expect(box.forChat('th-a').map((e) => e.id)).toEqual(['local:a3', 'local:a1', 'local:a2'])
    expect(box.forChat('th-b').map((e) => e.id)).toEqual(['local:b1'])

    box.forget('local:a1')
    expect(box.forChat('th-a').map((e) => e.id)).toEqual(['local:a3', 'local:a2'])

    box.forgetChat('th-a')
    expect(box.forChat('th-a')).toEqual([])
    expect(box.forChat('th-b').map((e) => e.id)).toEqual(['local:b1'])
  })

  it('compacts oversized inline images safely while preserving disk paths and text under quota', () => {
    const bigData = 'A'.repeat(300_000)
    const parts: ChatPart[] = [
      { text: 'Check this screenshot' },
      {
        image: {
          name: 'big.png',
          mime: 'image/png',
          data: bigData,
          thumb: 'data:image/png;base64,THUMB',
          path: 'E:/work/app/big.png',
        },
      },
      {
        image: {
          name: 'small.png',
          mime: 'image/png',
          data: 'SMALL',
          thumb: 'data:image/png;base64,THUMB2',
        },
      },
    ]

    const compacted = compactPartsForStorage(parts)
    expect(compacted).toEqual([
      { text: 'Check this screenshot' },
      { file: { name: 'big.png', path: 'E:/work/app/big.png' } },
      { image: { name: 'small.png', mime: 'image/png', data: 'SMALL' } },
    ])

    // Under tight quota, aggressive compaction drops even small inline image blobs to save text.
    const tight = memoryKept(1200)
    const box = keptOutbox(tight)
    box.keep(
      entry('local:tight', {
        parts: [
          { text: 'Keep my prompt safe' },
          {
            image: {
              name: 'clip.png',
              mime: 'image/png',
              data: 'B'.repeat(2000),
              path: 'E:/work/clip.png',
            },
          },
        ],
      }),
    )
    const [saved] = keptOutbox(tight).all()
    expect(saved?.parts).toEqual([
      { text: 'Keep my prompt safe' },
      { file: { name: 'clip.png', path: 'E:/work/clip.png' } },
    ])
  })

  it('evicts oldest entries under extreme quota pressure and ignores corrupt JSON', () => {
    const tight = memoryKept(450)
    const box = keptOutbox(tight)
    box.keep(entry('local:old', { parts: [{ text: 'older message '.repeat(18) }] }))
    box.keep(entry('local:new', { parts: [{ text: 'newest prompt' }] }))
    expect(
      keptOutbox(tight)
        .all()
        .map((e) => e.id),
    ).toEqual(['local:new'])

    tight.all.set(OUTBOX_KEY, '{corrupt')
    expect(keptOutbox(tight).all()).toEqual([])
  })
})

describe('outbox startup reconciliation (S024 / S026)', () => {
  const userMsg = (id: string, text: string): { event: DomainEvent } => ({
    event: {
      type: 'item.completed',
      item: {
        id,
        turnId: 't1',
        type: 'message',
        role: 'user',
        status: 'completed',
        text,
        createdAt: 100,
      },
    },
  })

  const queued = (
    id: string,
    clientSubmissionId?: string,
  ): QueuedTurn & { clientSubmissionId?: string } => ({
    id,
    text: 'queued',
    attachments: [],
    createdAt: 100,
    ...(clientSubmissionId ? { clientSubmissionId } : {}),
  })

  it('matches submission ids against both server history and server queue (by id or clientSubmissionId)', () => {
    const history = [userMsg('local:in-history', 'already ran')]
    const queue = [queued('local:in-queue'), queued('srv-q1', 'local:by-sub-id')]

    expect(serverOwnsSubmission('local:in-history', history, queue)).toBe(true)
    expect(serverOwnsSubmission('local:in-queue', history, queue)).toBe(true)
    expect(serverOwnsSubmission('local:by-sub-id', history, queue)).toBe(true)
    expect(serverOwnsSubmission('local:missing', history, queue)).toBe(false)

    const { owned, missing } = reconcileThreadEntries(
      [
        entry('local:in-history'),
        entry('local:in-queue'),
        entry('local:by-sub-id'),
        entry('local:missing'),
      ],
      history,
      queue,
    )
    expect(owned.map((e) => e.id)).toEqual([
      'local:in-history',
      'local:in-queue',
      'local:by-sub-id',
    ])
    expect(missing.map((e) => e.id)).toEqual(['local:missing'])
  })

  it('classifies unstarted new chats, existing threads, and deleted orphans without cross-chat leaks', () => {
    const unstarted1 = entry('local:u1', {
      chat: 'ui-new',
      thread: undefined,
      start: { summary: summary('ui-new'), where: { isolate: true, base: 'main' } },
    })
    const unstarted2 = entry('local:u2', {
      chat: 'ui-new',
      thread: undefined,
      start: { summary: summary('ui-new'), where: { isolate: true, base: 'main' } },
    })
    const aliased = entry('local:a1', { chat: 'ui-aliased', thread: undefined })
    const existing = entry('local:e1', { chat: 'th-1', thread: 'th-1' })
    const deleted = entry('local:d1', { chat: 'th-gone', thread: 'th-gone' })

    const plan = planOutboxRecovery([unstarted1, unstarted2, aliased, existing, deleted], {
      threadOf: (chat) => (chat === 'ui-aliased' ? 'th-2' : undefined),
      hasSession: (threadId) => threadId === 'th-1' || threadId === 'th-2',
    })

    expect(plan.unstarted).toHaveLength(1)
    expect(plan.unstarted[0]?.chat).toBe('ui-new')
    expect(plan.unstarted[0]?.entries.map((e) => e.id)).toEqual(['local:u1', 'local:u2'])
    expect(plan.unstarted[0]?.start.where).toEqual({ isolate: true, base: 'main' })

    expect(plan.reconcile.map((g) => [g.chat, g.thread, g.entries.map((e) => e.id)])).toEqual([
      ['ui-aliased', 'th-2', ['local:a1']],
      ['th-1', 'th-1', ['local:e1']],
    ])
    expect(plan.orphans.map((e) => e.id)).toEqual(['local:d1'])
  })
})

describe('createPendingQueue local controls (S026)', () => {
  it('tracks all pending/chained unsent ids and cancels active or chained items cleanly', () => {
    const queue = createPendingQueue<{ text: string }>()
    const wake1 = vi.fn()

    const m1 = queue.enqueue('th-1', {
      id: 'local:1',
      chat: 'th-1',
      queued: true,
      move: 'claude-code',
      data: { text: 'first' },
    })
    queue.enqueue('th-1', {
      id: 'local:2',
      chat: 'th-1',
      queued: true,
      move: 'claude-code',
      data: { text: 'second' },
    })
    expect(queue.queuedIds('th-1')).toEqual(['local:1', 'local:2'])
    expect(queue.hasPending('th-1', 'local:1')).toBe(true)
    expect(queue.hasPending('th-1', 'local:2')).toBe(true)

    // Claim m1 as active and waiting on atRest with a move sign.
    const claimed = queue.next('th-1')
    expect(claimed?.id).toBe('local:1')
    m1.moveSign = 'move:local:1'
    m1.wake = wake1

    // Cancel chained item m2 first (was never in chat.held before!).
    const c2 = queue.cancel('th-1', 'local:2')
    expect(c2).toMatchObject({ ok: true, wasActive: false })
    expect(queue.queuedIds('th-1')).toEqual(['local:1'])
    expect(queue.hasMove('th-1')).toBe(true)

    // Now cancel active item m1: wakes atRest, returns moveSign, clears move.
    const c1 = queue.cancel('th-1', 'local:1')
    expect(c1).toMatchObject({
      ok: true,
      wasActive: true,
      moveSign: 'move:local:1',
      remaining: [],
    })
    expect(wake1).toHaveBeenCalledTimes(1)
    expect(m1.cancelled).toBe(true)
    expect(queue.hasPending('th-1')).toBe(false)
    expect(queue.hasMove('th-1')).toBe(false)
  })

  it('hands off cancel/move/promote to the server once markDispatched is called', () => {
    const queue = createPendingQueue<{ text: string }>()
    queue.enqueue('th-1', { id: 'local:1', chat: 'th-1', queued: true, data: { text: 'go' } })
    queue.next('th-1')
    queue.markDispatched('th-1', 'local:1')

    expect(queue.hasPending('th-1', 'local:1')).toBe(false)
    expect(queue.cancel('th-1', 'local:1')).toEqual({ ok: false })
    expect(queue.move('th-1', 'local:1', 'up')).toEqual({ ok: false })
    expect(queue.promote('th-1', 'local:1')).toEqual({ ok: false })
  })

  it('supports reordering and promoting chained items ahead of an active atRest wait', () => {
    const queue = createPendingQueue<{ text: string }>()
    const wake1 = vi.fn()

    const m1 = queue.enqueue('th-1', {
      id: 'local:1',
      chat: 'th-1',
      queued: true,
      move: 'claude-code',
      data: { text: 'first' },
    })
    queue.enqueue('th-1', {
      id: 'local:2',
      chat: 'th-1',
      queued: true,
      move: 'claude-code',
      data: { text: 'second' },
    })
    queue.enqueue('th-1', {
      id: 'local:3',
      chat: 'th-1',
      queued: true,
      move: 'claude-code',
      data: { text: 'third' },
    })

    queue.next('th-1')
    m1.moveSign = 'move:local:1'
    m1.wake = wake1

    // Move local:3 up ahead of local:2 (neither active).
    const moved = queue.move('th-1', 'local:3', 'up')
    expect(moved).toEqual({
      ok: true,
      changed: true,
      order: ['local:1', 'local:3', 'local:2'],
    })
    expect(wake1).not.toHaveBeenCalled()

    // Promote local:2 (Send now on a chained item): yields active m1 and puts local:2 first!
    const promoted = queue.promote('th-1', 'local:2')
    expect(promoted).toEqual({
      ok: true,
      changed: true,
      order: ['local:2', 'local:1', 'local:3'],
      yieldedSign: 'move:local:1',
    })
    expect(m1.yielded).toBe(true)
    expect(wake1).toHaveBeenCalledTimes(1)

    // Pump releases m1 back to queue, then claims local:2 next!
    queue.yieldActive('th-1', 'local:1')
    expect(queue.next('th-1')?.id).toBe('local:2')
    expect(queue.queuedIds('th-1')).toEqual(['local:2', 'local:1', 'local:3'])
  })

  it('cancels all non-dispatched pending items on cancelAll (chat delete)', () => {
    const queue = createPendingQueue<string>()
    const wake = vi.fn()
    const m1 = queue.enqueue('ui-1', { id: 'local:1', chat: 'ui-1', queued: false, data: 'a' })
    queue.enqueue('ui-1', { id: 'local:2', chat: 'ui-1', queued: true, data: 'b' })
    queue.next('ui-1')
    m1.wake = wake

    const cancelled = queue.cancelAll('ui-1')
    expect(cancelled.map((i) => i.id)).toEqual(['local:1', 'local:2'])
    expect(wake).toHaveBeenCalledTimes(1)
    expect(queue.hasPending('ui-1')).toBe(false)
  })
})
