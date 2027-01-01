// @vitest-environment happy-dom
import type { ChatSummary, SentNote } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = {
  watched: false,
  chats: [] as ChatSummary[],
  pinged: [] as string[],
  unpinged: [] as string[],
}
vi.mock('../../chat/store', () => ({
  chatWatched: () => store.watched,
  pinged: (id: string) => store.pinged.push(id),
  unpinged: (id: string) => store.unpinged.push(id),
  toldChats: () => store.chats,
}))
const test = vi.fn(async (): Promise<SentNote> => came)
let came: SentNote
let front: (on: boolean) => void
window.yolren = {
  notifications: {
    test,
    state: async () => came.state,
    onFront: (listener: (on: boolean) => void) => (front = listener),
  },
} as unknown as NonNullable<typeof window.yolren>

const { outcomeOf, ping } = await import('./ping')
const { notesHere } = await import('./here')
const { setNotifyLevel } = await import('./choices')
const { setMuted } = await import('../sidebar/muted')

const ready = { text: 'The build is up.', why: 'ready' } as const
const needs = { text: 'Which one?', why: 'needs' } as const

beforeEach(() => {
  store.watched = false
  store.chats = [{ id: 'a', title: 'Fix the login' } as ChatSummary]
  store.pinged = []
  store.unpinged = []
  came = { sent: true, state: 'on' }
  test.mockClear()
  front(false)
  setNotifyLevel('all')
})

describe('a ping', () => {
  it('is a notification named by its chat, and urgent', async () => {
    await expect(ping('a', ready)).resolves.toBe('shown')
    expect(test).toHaveBeenLastCalledWith(
      expect.objectContaining({
        tag: 'a',
        title: 'Fix the login',
        body: 'The build is up.',
        urgent: true,
      }),
    )
    expect(store.pinged).toEqual(['a'])
    await ping('a', needs)
    expect(test).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: 'Needs you: Which one?', urgent: true }),
    )
  })

  it('comes up in the window while that is in front on another chat', async () => {
    front(true)
    await expect(ping('a', ready)).resolves.toBe('window')
    expect(notesHere()).toMatchObject([{ tag: 'a', title: 'Fix the login' }])
    expect(test).not.toHaveBeenCalled()
  })

  it('is not sent to somebody who looks at the chat, muted it, or wants no notifications', async () => {
    store.watched = true
    await expect(ping('a', needs)).resolves.toBe('watching')
    store.watched = false
    setMuted('a', true)
    await expect(ping('a', needs)).resolves.toBe('muted')
    setMuted('a', false)
    setNotifyLevel('off')
    await expect(ping('a', needs)).resolves.toBe('off')
    await expect(ping('nobody', needs)).resolves.toBe('failed')
    expect(test).not.toHaveBeenCalled()
    expect(store.pinged).toEqual([])
    // Who only wants what needs them hears both.
    setNotifyLevel('needs-you')
    await expect(ping('a', ready)).resolves.toBe('shown')
  })

  it('leaves the place to other news where nobody can have seen it', async () => {
    await ping('a', ready)
    came = { sent: true, state: 'quiet' }
    await ping('a', ready)
    expect(store.unpinged).toEqual([])
    came = { sent: false, state: 'on' }
    await expect(ping('a', ready)).resolves.toBe('failed')
    came = { sent: false, state: 'app-off' }
    await expect(ping('a', ready)).resolves.toBe('blocked')
    expect(store.unpinged).toEqual(['a', 'a'])
  })

  it.each([
    [{ sent: true, state: 'urgent-only' }, 'shown'],
    [{ sent: true, state: 'quiet' }, 'listed'],
    [{ sent: true, state: 'list-only' }, 'listed'],
    [{ sent: true, state: 'unknown' }, 'sent'],
    [{ sent: false, state: 'on' }, 'failed'],
    [{ sent: false, state: 'app-off' }, 'blocked'],
    [{ sent: false, state: 'on', waits: true }, 'waiting'],
  ] as const)('%o is told as %s', (sent, outcome) => expect(outcomeOf(sent)).toBe(outcome))
})
