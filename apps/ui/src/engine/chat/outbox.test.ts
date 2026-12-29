import type { ChatPart, ChatSetup, ChatSummary } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { QueuedTurn } from '../core/dev'
import { itemCompleted, memoryKept } from './chat.test-support'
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

const enqueueMoves = (
  queue: ReturnType<typeof createPendingQueue<{ text: string }>>,
  specs: Array<[string, string]>,
) =>
  specs.map(([id, text]) =>
    queue.enqueue('th-1', { id, chat: 'th-1', queued: true, move: 'claude-code', data: { text } }),
  )

describe('keptOutbox persistence (S024 / S026 / S034)', () => {
  it('persists unsent messages with start options (where, from, account) across restarts', () => {
    const kept = memoryKept()
    const parts: ChatPart[] = [
      { text: 'Start isolated' },
      { file: { name: 'a.ts', path: 'E:/work/app/a.ts' } },
    ]
    const start = {
      summary: summary('ui-1'),
      where: { isolate: true, base: 'feat/outbox' },
      from: 'th-prev',
      account: 'work',
    }
    keptOutbox(kept).keep(entry('local:1', { chat: 'ui-1', thread: undefined, parts, start }))

    expect(keptOutbox(kept).all()).toEqual([
      { id: 'local:1', chat: 'ui-1', parts, setup, at: 1000, start },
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
    const box = keptOutbox(memoryKept())
    for (const [id, chat] of [
      ['local:a1', 'th-a'],
      ['local:b1', 'th-b'],
      ['local:a2', 'th-a'],
      ['local:a3', 'th-a'],
    ] as const) {
      box.keep(entry(id, { chat, thread: chat }))
    }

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
    const parts: ChatPart[] = [
      { text: 'Check this screenshot' },
      {
        image: {
          name: 'big.png',
          mime: 'image/png',
          data: 'A'.repeat(300_000),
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

    expect(compactPartsForStorage(parts)).toEqual([
      { text: 'Check this screenshot' },
      { file: { name: 'big.png', path: 'E:/work/app/big.png' } },
      { image: { name: 'small.png', mime: 'image/png', data: 'SMALL' } },
    ])

    const tight = memoryKept(1200)
    keptOutbox(tight).keep(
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
    expect(keptOutbox(tight).all()[0]?.parts).toEqual([
      { text: 'Keep my prompt safe' },
      { file: { name: 'clip.png', path: 'E:/work/clip.png' } },
    ])
  })

  it('keeps a recording, and says in words that one too long to keep is gone', () => {
    const voice = (data: string, path?: string) => ({
      file: { name: 'voice-message-3200ms.wav', voice: data, ...(path ? { path } : {}) },
    })
    const box = keptOutbox(memoryKept())
    box.keep(entry('local:voice', { parts: [voice('UklG')] }))
    expect(box.all()[0]?.parts).toEqual([voice('UklG')])
    expect(
      compactPartsForStorage([voice('A'.repeat(1_500_001)), voice('UklG', '/a/1b-voice.wav')]),
    ).toEqual([
      { text: ' [Voice message 0:03] (this recording was too long to keep) ' },
      { file: { name: 'voice-message-3200ms.wav', path: '/a/1b-voice.wav' } },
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
    const history = [
      {
        event: itemCompleted({
          id: 'local:in-history',
          type: 'message',
          role: 'user',
          text: 'already ran',
          createdAt: 100,
        }),
      },
    ]
    const queue = [queued('local:in-queue'), queued('srv-q1', 'local:by-sub-id')]

    const cases: Array<[string, boolean]> = [
      ['local:in-history', true],
      ['local:in-queue', true],
      ['local:by-sub-id', true],
      ['local:missing', false],
    ]
    for (const [id, expected] of cases) {
      expect(serverOwnsSubmission(id, history, queue)).toBe(expected)
    }

    const { owned, missing } = reconcileThreadEntries(
      cases.map(([id]) => entry(id)),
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
    const unstartedStart = { summary: summary('ui-new'), where: { isolate: true, base: 'main' } }
    const plan = planOutboxRecovery(
      [
        entry('local:u1', { chat: 'ui-new', thread: undefined, start: unstartedStart }),
        entry('local:u2', { chat: 'ui-new', thread: undefined, start: unstartedStart }),
        entry('local:a1', { chat: 'ui-aliased', thread: undefined }),
        entry('local:e1', { chat: 'th-1', thread: 'th-1' }),
        entry('local:d1', { chat: 'th-gone', thread: 'th-gone' }),
      ],
      {
        threadOf: (chat) => (chat === 'ui-aliased' ? 'th-2' : undefined),
        hasSession: (threadId) => threadId === 'th-1' || threadId === 'th-2',
      },
    )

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
    const [m1] = enqueueMoves(queue, [
      ['local:1', 'first'],
      ['local:2', 'second'],
    ])

    expect(queue.queuedIds('th-1')).toEqual(['local:1', 'local:2'])
    expect(queue.hasPending('th-1', 'local:1')).toBe(true)
    expect(queue.hasPending('th-1', 'local:2')).toBe(true)

    expect(queue.next('th-1')?.id).toBe('local:1')
    m1!.moveSign = 'move:local:1'
    m1!.wake = wake1

    expect(queue.cancel('th-1', 'local:2')).toMatchObject({ ok: true, wasActive: false })
    expect(queue.queuedIds('th-1')).toEqual(['local:1'])
    expect(queue.hasMove('th-1')).toBe(true)

    expect(queue.cancel('th-1', 'local:1')).toMatchObject({
      ok: true,
      wasActive: true,
      moveSign: 'move:local:1',
      remaining: [],
    })
    expect(wake1).toHaveBeenCalledTimes(1)
    expect(m1!.cancelled).toBe(true)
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
    const [m1] = enqueueMoves(queue, [
      ['local:1', 'first'],
      ['local:2', 'second'],
      ['local:3', 'third'],
    ])

    queue.next('th-1')
    m1!.moveSign = 'move:local:1'
    m1!.wake = wake1

    expect(queue.move('th-1', 'local:3', 'up')).toEqual({
      ok: true,
      changed: true,
      order: ['local:1', 'local:3', 'local:2'],
    })
    expect(wake1).not.toHaveBeenCalled()

    expect(queue.promote('th-1', 'local:2')).toEqual({
      ok: true,
      changed: true,
      order: ['local:2', 'local:1', 'local:3'],
      yieldedSign: 'move:local:1',
    })
    expect(m1!.yielded).toBe(true)
    expect(wake1).toHaveBeenCalledTimes(1)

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

    expect(queue.cancelAll('ui-1').map((i) => i.id)).toEqual(['local:1', 'local:2'])
    expect(wake).toHaveBeenCalledTimes(1)
    expect(queue.hasPending('ui-1')).toBe(false)
  })
})
