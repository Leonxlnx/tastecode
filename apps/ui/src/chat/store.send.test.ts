// @vitest-environment happy-dom
import type { ChatSetup } from '@yolren/contracts'
import { beforeEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => [] as { type: string; ahead?: boolean }[])

vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    on: () => () => {},
    send: (message: { type: string }) => sent.push(message),
  },
  request: vi.fn(),
}))

const { CONTINUE } = await import('./resume')
const { sendMessage } = await import('./store')

const SETUP: ChatSetup = { agent: 'codex', model: 'gpt', effort: 'medium', mode: 'auto' }

beforeEach(() => {
  sent.length = 0
})

it('sends Continue before the messages that wait, and everything else behind them', () => {
  sendMessage('c1', [{ text: CONTINUE }], SETUP)
  sendMessage('c1', [{ text: 'and the tests' }], SETUP)
  const messages = sent.filter((one) => one.type === 'chat.send')
  expect(messages.map((one) => one.ahead)).toEqual([true, undefined])
})
