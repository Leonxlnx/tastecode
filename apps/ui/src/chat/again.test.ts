// @vitest-environment happy-dom
import {
  CREATIFY_MESSAGE_PREFIX,
  CREATIFY_PATH,
  type ChatInfo,
  type ChatItem,
} from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
  request,
}))
const sendMessage = vi.hoisted(() => vi.fn())
vi.mock('./store', async (actual) => ({
  ...(await actual<typeof import('./store')>()),
  sendMessage,
}))

const { FORM_REPLY_PREFIX, PASSED_ON_PREFIX, UNTIL_PROMPT_PREFIX } =
  await import('../engine/core/dev')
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

  it('asks in a few words once the agent had begun', async () => {
    const again = ['c1', [{ text: TRY_AGAIN }], { agent: 'codex' }]
    await tryAgain('c1', [user('u1', { text: 'Go' }), words, failed('t1')], 't1', info())
    expect(sendMessage).toHaveBeenLastCalledWith(...again)
    await tryAgain('c1', [failed('t1')], 't1', info())
    expect(sendMessage).toHaveBeenLastCalledWith(...again)
  })

  const resent = async (message: ChatItem) => {
    await tryAgain('c1', [message, failed('t1')], 't1', info())
    return sendMessage.mock.lastCall?.[1]
  }

  it('sends a file that was pasted in with its text', async () => {
    expect(await resent(user('u1', { text: 'Go' }, { file: 'notes.txt', pasted: 'a\nb' }))).toEqual(
      [{ text: 'Go' }, { file: { name: 'notes.txt', text: 'a\nb' } }],
    )
    // One that could not go the first time says so again.
    expect(await resent(user('u1', { text: 'Go' }, { file: 'big.bin' }))).toEqual([
      { text: 'Go' },
      { file: { name: 'big.bin' } },
    ])
  })

  it('sends a picture the agent did not take as the words it went as', async () => {
    expect(await resent(user('u1', { text: 'Look' }, { image: 'a.png' }))).toEqual([
      { text: 'Look' },
      { text: ' [a.png] (not attached: this agent takes no images here) ' },
    ])
  })

  it('has Creatify on again when it was, whatever the box says now', async () => {
    expect(await resent(user(`${CREATIFY_MESSAGE_PREFIX}1`, { text: 'A poster' }))).toEqual([
      { text: 'A poster' },
      { file: { name: 'Creatify', path: CREATIFY_PATH } },
    ])
  })

  it('keeps a log that was passed on from counting as your wish', async () => {
    // One you sent on, and one that `/until` sent by itself.
    for (const prefix of [PASSED_ON_PREFIX, UNTIL_PROMPT_PREFIX])
      expect(await resent(user(`${prefix}1`, { text: 'Codex failed' }))).toEqual([
        { text: 'Codex failed', passedOn: true },
      ])
  })

  it("keeps the labels of an agent's form from counting as your wish", async () => {
    const answers = { text: 'Use Codex for the review?: No' }
    expect(await resent(user(`${FORM_REPLY_PREFIX}1`, answers))).toEqual([
      { ...answers, formReply: true },
    ])
  })

  it('sends one message for two presses while a picture is still read', async () => {
    let answer = (_: unknown) => {}
    request.mockReturnValueOnce(new Promise((done) => (answer = done)))
    const items = [user('u1', { image: 'a.png', path: '/tmp/again-a.png' }), failed('t1')]
    const first = tryAgain('c1', items, 't1', info())
    await tryAgain('c1', items, 't1', info())
    answer({ url: 'data:image/png;base64,UElD' })
    await first
    expect(sendMessage).toHaveBeenCalledOnce()
    expect(sendMessage.mock.lastCall?.[1]).toEqual([
      { image: { name: 'a.png', mime: 'image/png', data: 'UElD' } },
    ])
  })
})
