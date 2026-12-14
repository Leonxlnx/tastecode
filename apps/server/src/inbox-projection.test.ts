import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PRODUCT_NAME, type DomainEvent } from '@harness/contracts'
import {
  applyInboxProjectionEvent,
  emptyInboxProjection,
  isEmptyInboxProjection,
} from './inbox-projection.js'
import { Store } from './store.js'

const restartNotice = (name: string): DomainEvent => ({
  type: 'thread.error',
  threadId: 'thread-1',
  message: `Turn interrupted: ${name} restarted. Send a new message to continue.`,
})
const cut: DomainEvent = { type: 'turn.completed', turnId: 'turn-1', status: 'interrupted' }
const realError: DomainEvent = {
  type: 'thread.error',
  threadId: 'thread-1',
  message: 'The agent exited (code 1).',
}

describe('a turn cut by a restart', () => {
  it('reads as stopped, not failed, in the wording of every product name', () => {
    for (const name of [PRODUCT_NAME, 'TasteCode']) {
      const projection = emptyInboxProjection()
      applyInboxProjectionEvent(projection, cut)
      applyInboxProjectionEvent(projection, restartNotice(name))
      expect(projection.last).toBe('idle')
      expect(projection.stopped).toBe(true)
      expect(isEmptyInboxProjection(projection)).toBe(false)
    }
  })

  it('stops reading as stopped once another turn ends or a real error comes', () => {
    const next = emptyInboxProjection()
    applyInboxProjectionEvent(next, cut)
    applyInboxProjectionEvent(next, restartNotice(PRODUCT_NAME))
    applyInboxProjectionEvent(next, {
      type: 'turn.completed',
      turnId: 'turn-2',
      status: 'completed',
    })
    expect(next.stopped).toBeUndefined()
    expect(isEmptyInboxProjection(next)).toBe(true)

    const failed = emptyInboxProjection()
    applyInboxProjectionEvent(failed, cut)
    applyInboxProjectionEvent(failed, restartNotice(PRODUCT_NAME))
    applyInboxProjectionEvent(failed, realError)
    expect(failed.stopped).toBeUndefined()
    expect(failed.last).toBe('failed')

    // A turn the user stopped is not one the app's closing cut.
    const own = emptyInboxProjection()
    applyInboxProjectionEvent(own, cut)
    expect(own.stopped).toBeUndefined()
  })

  it('still reads a real error as failed, also one after a restart-cut turn', () => {
    const alone = emptyInboxProjection()
    applyInboxProjectionEvent(alone, realError)
    expect(alone.last).toBe('failed')

    const after = emptyInboxProjection()
    applyInboxProjectionEvent(after, cut)
    applyInboxProjectionEvent(after, restartNotice(PRODUCT_NAME))
    applyInboxProjectionEvent(after, realError)
    expect(after.last).toBe('failed')

    const failedTurn = emptyInboxProjection()
    applyInboxProjectionEvent(failedTurn, cut)
    applyInboxProjectionEvent(failedTurn, restartNotice(PRODUCT_NAME))
    applyInboxProjectionEvent(failedTurn, {
      type: 'turn.completed',
      turnId: 'turn-2',
      status: 'failed',
    })
    expect(failedTurn.last).toBe('failed')
  })

  it('is not failed after the store reopens and recovers it, until a real error comes', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harness-restart-inbox-'))
    const file = path.join(dir, 'harness.db')
    const seeded = new Store(file)
    seeded.addProject('/repo')
    seeded.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'Pending' })
    seeded.append('thread-1', {
      type: 'turn.started',
      turn: { id: 'turn-1', threadId: 'thread-1', status: 'running', createdAt: 1 },
    })
    seeded.close()

    const restarted = new Store(file)
    try {
      expect(restarted.recoverInterruptedThreads()).toEqual(['thread-1'])
      const events = restarted.history('thread-1').map(({ event }) => event)
      expect(events.at(-1)).toMatchObject({ type: 'thread.error' })
      expect(restarted.inboxProjections().get('thread-1')?.last ?? 'idle').toBe('idle')
      expect(restarted.inboxProjections().get('thread-1')?.stopped).toBe(true)

      restarted.append('thread-1', realError)
      expect(restarted.inboxProjections().get('thread-1')?.last).toBe('failed')
    } finally {
      restarted.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('Inbox projection allocation', () => {
  it('does not allocate tracking sets for an idle thread', () => {
    const projection = emptyInboxProjection()
    expect(projection).toEqual({ last: 'idle' })
    expect(isEmptyInboxProjection(projection)).toBe(true)
  })

  it('keeps tracking sets only while requests are pending', () => {
    const projection = emptyInboxProjection()

    applyInboxProjectionEvent(projection, {
      type: 'approval.requested',
      request: { id: 'approval-1', kind: 'command', createdAt: 1 },
    })
    applyInboxProjectionEvent(projection, {
      type: 'user_input.requested',
      request: {
        id: 'input-1',
        turnId: 'turn-1',
        questions: [
          {
            id: 'question-1',
            header: 'Continue',
            question: 'Continue?',
            allowOther: false,
            secret: false,
            options: [{ label: 'Yes', description: 'Continue the work.' }],
          },
        ],
        autoResolutionMs: null,
        createdAt: 1,
      },
    })

    expect(projection.approvals).toEqual(new Set(['approval-1']))
    expect(projection.inputs).toEqual(new Set(['input-1']))
    expect(isEmptyInboxProjection(projection)).toBe(false)

    applyInboxProjectionEvent(projection, { type: 'approval.resolved', id: 'approval-1' })
    applyInboxProjectionEvent(projection, { type: 'user_input.resolved', id: 'input-1' })

    expect(projection).toEqual({ last: 'idle' })
    expect(isEmptyInboxProjection(projection)).toBe(true)
  })
})
