// @vitest-environment happy-dom
import type { ChatInfo, ChatItem, ClientMessage, HostMessage } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
