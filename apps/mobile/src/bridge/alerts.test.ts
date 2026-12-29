import { describe, expect, it } from 'vitest'
import type { ChatState } from '../view/types'
import { alertChanges } from './alerts'

function chat(id: string, state: ChatState) {
  return { id, state, archived: false, wakeAt: null, requestPreview: 'private command' }
}

describe('chat alerts', () => {
  it('counts waiting chats silently on connection and ignores repeat reads', () => {
    const list = [chat('a', 'approval'), chat('b', 'input'), chat('c', 'working')]
    const first = alertChanges(undefined, list)
    expect(first.batch).toEqual({ badge: 2, initial: true, post: [], remove: [] })
    expect(alertChanges(first.next, list).batch.post).toEqual([])
  })

  it('replaces an alert for the same chat and withdraws a desktop answer', () => {
    const first = alertChanges(new Map([['a', 'working']]), [chat('a', 'approval')])
    expect(first.batch.post).toEqual([{ id: 'a', kind: 'approval' }])
    const changed = alertChanges(first.next, [chat('a', 'input')])
    expect(changed.batch).toMatchObject({ remove: ['a'], post: [{ id: 'a', kind: 'input' }] })
    expect(alertChanges(changed.next, [chat('a', 'idle')]).batch).toMatchObject({
      remove: ['a'],
      post: [],
      badge: 0,
    })
  })

  it('posts once, skips the visible chat and keeps command text out', () => {
    const { next } = alertChanges(undefined, [chat('a', 'working'), chat('b', 'working')])
    const { batch } = alertChanges(
      next,
      [chat('a', 'idle'), chat('a', 'idle'), chat('b', 'approval'), chat('c', 'input')],
      'b',
    )
    expect(batch.post).toEqual([
      { id: 'a', kind: 'finished' },
      { id: 'c', kind: 'input' },
    ])
    expect(batch.badge).toBe(2)
    expect(JSON.stringify(batch)).not.toContain('private')
  })

  it('clears removed, archived and snoozed chats and never calls failure a finish', () => {
    const { next } = alertChanges(undefined, [chat('a', 'input'), chat('b', 'working')])
    const { batch } = alertChanges(next, [
      chat('b', 'failed'),
      { ...chat('c', 'input'), archived: true },
      { ...chat('d', 'approval'), wakeAt: 123 },
    ])
    expect(batch).toMatchObject({
      badge: 0,
      post: [{ id: 'b', kind: 'failed' }],
      remove: ['b', 'a'],
    })
  })

  it('says once that a chat stopped with an error, and not as finished', () => {
    const first = alertChanges(undefined, [chat('a', 'working'), chat('b', 'failed')])
    const failed = alertChanges(first.next, [chat('a', 'failed'), chat('b', 'failed')])
    expect(failed.batch.post).toEqual([{ id: 'a', kind: 'failed' }])
    expect(failed.batch.badge).toBe(0)
    expect(
      alertChanges(failed.next, [chat('a', 'failed'), chat('b', 'failed')]).batch.post,
    ).toEqual([])
  })

  it('stays quiet about an old failure that comes back from the archive', () => {
    const { next } = alertChanges(undefined, [chat('a', 'idle')])
    expect(alertChanges(next, [chat('a', 'idle'), chat('b', 'failed')]).batch.post).toEqual([])
  })
})
