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

const list = (state: string) =>
  hear({
    type: 'chat.list',
    chats: [{ id: 'a', title: 'Fix the login', unread: false, state, updated: 1 }],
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
