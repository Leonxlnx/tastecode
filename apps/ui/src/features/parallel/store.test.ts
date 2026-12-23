import type { ClientMessage, HostMessage, ParallelGroup } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runParallel } from './parallel'
import { keepRun, readGroups, shownGroups, stopGroup } from './store'

// The window's bridge is not there in Node: each request is answered by the test.
const bridge = vi.hoisted(() => ({
  sent: [] as ClientMessage[],
  answer: (_message: ClientMessage): unknown => ({}),
}))
vi.mock('../../host', () => ({
  host: { engine: false },
  request: (make: (id: string) => ClientMessage) => {
    const message = make('id')
    bridge.sent.push(message)
    return Promise.resolve(bridge.answer(message) as HostMessage)
  },
}))
vi.mock('../links/open', () => ({ askPanel: () => true }))

const group: ParallelGroup = {
  id: 'g1',
  cwd: 'E:/shop',
  prompt: 'Fix the cart',
  created: 1,
  runs: [{ number: 1, chat: 'th-1', provider: 'codex', state: 'working', checkoutRemoved: false }],
}
const lists = () => bridge.sent.filter((message) => message.type === 'parallel.list').length

beforeEach(async () => {
  bridge.answer = () => ({ groups: [group] })
  await readGroups('E:/shop')
  bridge.sent.length = 0
})

describe('the parallel runs the window knows', () => {
  it('stay when one read fails, and say why it failed', async () => {
    bridge.answer = () => ({ groups: [], error: 'Not connected.' })
    await readGroups('E:/shop')
    expect(shownGroups()).toEqual({ cwd: 'E:/shop', groups: [group], error: 'Not connected.' })
    // The next good answer takes the reason away again; another folder shows none of them.
    bridge.answer = () => ({ groups: [group] })
    await readGroups('E:/shop')
    expect(shownGroups()).toEqual({ cwd: 'E:/shop', groups: [group] })
    bridge.answer = () => ({ groups: [], error: 'Not connected.' })
    await readGroups('E:/other')
    expect(shownGroups()).toEqual({ cwd: 'E:/other', groups: [], error: 'Not connected.' })
  })

  it('are read again after a start, a stop or a keep that got no answer', async () => {
    bridge.answer = (message) =>
      message.type === 'parallel.list' ? { groups: [group] } : { error: 'No answer.' }
    const setup = { agent: 'codex', model: 'gpt-5.5', effort: 'medium', mode: 'auto' } as const
    expect(await runParallel('2 Fix the cart', { cwd: 'E:/shop', setup })).toBe('No answer.')
    expect(lists()).toBe(1)
    expect(await stopGroup('g1')).toBe('No answer.')
    expect(lists()).toBe(2)
    expect(await keepRun('g1', 'th-1')).toBe('No answer.')
    expect(lists()).toBe(3)
    // Not for a folder that is not the one shown.
    await runParallel('2 Fix the cart', { cwd: 'E:/other', setup })
    expect(lists()).toBe(3)
  })
})
