// @vitest-environment happy-dom
import type { ChatInfo, ChatItem, ClientMessage, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent: ClientMessage[] = []
let hear: (message: HostMessage) => void = () => {}

vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    on: (listener: (message: HostMessage) => void) => {
      hear = listener
      return () => {}
    },
    send: (message: ClientMessage) => sent.push(message),
  },
  request: vi.fn(),
}))

const info = (more: Partial<ChatInfo> = {}) => ({ older: false, ...more }) as ChatInfo
const answer = (id: string): ChatItem => ({ id, kind: 'text', text: id })
const history = (chat: string, items: ChatItem[], more: Record<string, unknown> = {}) =>
  hear({ type: 'chat.history', chat, items, info: info(), ...more } as HostMessage)

beforeEach(() => {
  vi.resetModules()
  sent.length = 0
})
afterEach(() => {
  vi.useRealTimers()
})

describe('openChat', () => {
  it('asks again for a chat that could not be read, and only for that one', async () => {
    const store = await import('./store')
    const opened = () => sent.filter((message) => message.type === 'chat.open')
    store.openChat('a')
    history('a', [answer('note:load')], { failed: true })
    store.openChat('a')
    expect(opened()).toHaveLength(2)
    // One request at a time.
    store.openChat('a')
    expect(opened()).toHaveLength(2)
    history('a', [answer('m1')])
    store.openChat('a')
    expect(opened()).toHaveLength(2)
  })
})

describe('wholeChat', () => {
  it('says when the earlier turns did not come in time', async () => {
    vi.useFakeTimers()
    const store = await import('./store')
    store.openChat('a')
    history('a', [answer('m9')], { info: info({ older: true }) })
    const whole = store.wholeChat('a')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await whole).toMatchObject({ partial: true })
  })

  it('is whole once they came', async () => {
    const store = await import('./store')
    store.openChat('a')
    history('a', [answer('m9')], { info: info({ older: true }) })
    const whole = store.wholeChat('a')
    expect(sent.at(-1)).toEqual({ type: 'chat.older', chat: 'a', all: true })
    history('a', [answer('m1'), answer('m9')])
    expect(await whole).not.toHaveProperty('partial')
  })
})
