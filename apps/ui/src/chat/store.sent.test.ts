// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: { available: true, engine: false, demo: false, send: () => {}, on: () => () => {} },
}))

const { sendMessage, sendQueuedNow, tookSendHere } = await import('./store')

// Whether a chat's newest message is one the person just sent from this window (ChatView takes
// the chat to its end for it) or one that came by itself (it leaves the reader where they are).
describe('tookSendHere', () => {
  it('is true once for a message sent here', () => {
    sendMessage('c1', [{ text: 'hello' }], { agent: 'codex' } as never)
    expect(tookSendHere('c1')).toBe(true)
    expect(tookSendHere('c1')).toBe(false)
  })

  it('is true for a waiting message sent with Send now', () => {
    sendQueuedNow('c2', 'q1')
    expect(tookSendHere('c2')).toBe(true)
  })

  it('is false for a message nobody sent here (a waiting one going out by itself)', () => {
    expect(tookSendHere('c3')).toBe(false)
  })

  it('is false long after the send', () => {
    sendMessage('c4', [{ text: 'hello' }], { agent: 'codex' } as never)
    expect(tookSendHere('c4', Date.now() + 60_000)).toBe(false)
  })
})
