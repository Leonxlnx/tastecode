// @vitest-environment happy-dom
import type { ChatInfo, ChatItem } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
  request: vi.fn(),
}))
const sendMessage = vi.hoisted(() => vi.fn())
vi.mock('./store', async (actual) => ({
  ...(await actual<typeof import('./store')>()),
  sendMessage,
}))

const { TRY_AGAIN, tryAgain } = await import('./again')

const info = (can: Partial<NonNullable<ChatInfo['can']>> = {}) =>
  ({ setup: { agent: 'codex' }, can: { edit: false, ...can } }) as unknown as ChatInfo
const user = (id: string, ...parts: Extract<ChatItem, { kind: 'user' }>['parts']): ChatItem => ({
  id,
  kind: 'user',
  at: 1,
  parts,
})
const failed = (id: string): ChatItem => ({ id, kind: 'turn', state: 'failed', ms: 10, files: [] })
const words: ChatItem = { id: 'm1', kind: 'text', text: 'I will look.' }
const notice: ChatItem = { id: 'n1', kind: 'notice', text: 'Codex could not be reached' }

describe('Try again under a failed turn', () => {
  beforeEach(() => sendMessage.mockReset())

  it('sends your message again, with what was attached, when the agent did nothing', async () => {
    const mine = user('u2', { file: 'plan.md', path: 'E:/work/plan.md' }, { text: 'Build this.' })
    const items = [user('u1', { text: 'Hello' }), words, failed('t1'), mine, notice, failed('t2')]
    await tryAgain('c1', items, 't2', info())
    expect(sendMessage).toHaveBeenCalledWith(
      'c1',
      [{ file: { name: 'plan.md', path: 'E:/work/plan.md' } }, { text: 'Build this.' }],
      { agent: 'codex' },
      undefined,
      undefined,
    )
  })

  it('goes back to before it where the agent can', async () => {
    await tryAgain('c1', [user('u1', { text: 'Go' }), failed('t1')], 't1', info({ edit: true }))
    expect(sendMessage.mock.lastCall?.[4]).toBe('u1')
  })

  it('sends both messages when a second one had come before the turn failed', async () => {
    const items = [user('u1', { text: 'Go' }), user('u2', { text: 'Fast' }), failed('t1')]
    await tryAgain('c1', items, 't1', info({ edit: true }))
    expect(sendMessage.mock.lastCall?.[1]).toEqual([
      { text: 'Go' },
      { text: '\n\n' },
      { text: 'Fast' },
    ])
    expect(sendMessage.mock.lastCall?.[4]).toBeUndefined()
  })

  it('asks in a few words once the agent had begun, or what was attached is not known', async () => {
    const again = ['c1', [{ text: TRY_AGAIN }], { agent: 'codex' }]
    await tryAgain('c1', [user('u1', { text: 'Go' }), words, failed('t1')], 't1', info())
    expect(sendMessage).toHaveBeenLastCalledWith(...again)
    const pasted = user('u1', { file: 'notes.txt' }, { text: 'Go' })
    await tryAgain('c1', [pasted, failed('t1')], 't1', info())
    expect(sendMessage).toHaveBeenLastCalledWith(...again)
    await tryAgain('c1', [failed('t1')], 't1', info())
    expect(sendMessage).toHaveBeenLastCalledWith(...again)
  })
})
