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

  it('is not announced again by the popped-out side chat, which holds the same list', async () => {
    location.hash = '#side-chat'
    await import('./store')
    list('running')
    list('idle')
    expect(notify).not.toHaveBeenCalled()
  })
})
