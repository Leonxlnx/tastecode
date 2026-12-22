// @vitest-environment happy-dom
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let hear: (message: HostMessage) => void = () => {}

vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    on: (listener: (message: HostMessage) => void) => {
      hear = listener
      return () => {}
    },
    send: () => {},
  },
  request: vi.fn(),
}))

const list = (state: string, more: Partial<ChatSummary> = {}) =>
  hear({
    type: 'chat.list',
    chats: [{ id: 'a', title: 'Fix the login', unread: false, state, updated: 1, ...more }],
  } as unknown as HostMessage & { chats: ChatSummary[] })

const notify = vi.fn()

beforeEach(() => {
  vi.resetModules()
  notify.mockClear()
  window.yolren = { notify } as unknown as NonNullable<typeof window.yolren>
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
})

afterEach(() => {
  delete (window as { yolren?: unknown }).yolren
  location.hash = ''
  vi.restoreAllMocks()
})

describe('a chat that ends while its window is away', () => {
  it('is announced once by the main window', async () => {
    await import('./store')
    list('running')
    list('idle')
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      title: 'Fix the login',
      body: 'Finished',
      tag: 'a',
    })
  })

  it('says what it asks and what it answered', async () => {
    await import('./store')
    const body = () => (notify.mock.lastCall?.[0] as { body: string } | undefined)?.body
    list('running')
    list('waiting', {
      waiting: [{ id: 'q1', kind: 'question', text: 'Which colour?', since: 1 }],
    })
    expect(body()).toBe('Needs you: Which colour?')
    list('running')
    list('idle', { ended: { said: 'The login works again.' } })
    expect(body()).toBe('The login works again.')
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('says nothing for a turn the agent began itself that changed nothing', async () => {
    await import('./store')
    list('running')
    list('idle', { ended: { said: 'Still waiting for the build.', minor: true } })
    expect(notify).not.toHaveBeenCalled()
    // One that asks or fails is news whoever began it.
    list('running')
    list('failed', { ended: { minor: true } })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('says nothing while it is muted, and is unmuted once it is deleted', async () => {
    const store = await import('./store')
    const { isMuted, setMuted } = await import('../features/sidebar/muted')
    list('idle')
    setMuted('a', true)
    list('running')
    list('waiting')
    expect(notify).not.toHaveBeenCalled()
    setMuted('a', false)
    list('running')
    list('waiting')
    expect(notify).toHaveBeenCalledTimes(1)
    setMuted('a', true)
    store.deleteChat('a')
    expect(isMuted('a')).toBe(false)
  })

  it('is not announced again by the popped-out side chat, which holds the same list', async () => {
    location.hash = '#side-chat'
    await import('./store')
    list('running')
    list('idle')
    expect(notify).not.toHaveBeenCalled()
  })
})
