import type { ClientMessage, ParallelGroup } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import { commandsFor, ownCommand } from '../../chat/commands'
import { groupLines, runLine, runParallel } from './parallel'

// The window's bridge is not there in Node: every request is recorded and a start answers
// with a group of as many runs as it asked for.
const sent = vi.hoisted(() => [] as ClientMessage[])
const asked = vi.hoisted(() => [] as string[])
vi.mock('../../host', () => ({
  host: { engine: false },
  request: (make: (id: string) => ClientMessage) => {
    const message = make('id')
    sent.push(message)
    if (message.type !== 'parallel.start') return new Promise(() => {})
    const runs = Array.from({ length: message.models?.length ?? message.count }, (_, at) => ({
      number: at + 1,
      provider: 'codex',
      ...(message.models ? { model: message.models[at] } : {}),
      state: 'working',
      checkoutRemoved: false,
    }))
    const group: ParallelGroup = {
      id: 'g',
      cwd: message.cwd,
      prompt: message.prompt,
      created: 1,
      ...(message.source ? { source: message.source } : {}),
      runs: runs as ParallelGroup['runs'],
    }
    return Promise.resolve({ type: 'parallel.started', id: 'id', group })
  },
}))
vi.mock('../links/open', () => ({
  askPanel: (ask: { tool: string }) => {
    asked.push(ask.tool)
    return true
  },
}))

describe('/parallel', () => {
  it('exists only while the server has parallel runs on', () => {
    const names = (parallel?: boolean) =>
      commandsFor([], false, parallel === undefined ? {} : { parallel }).map((one) => one.name)
    expect(names()).not.toContain('parallel')
    expect(names(false)).not.toContain('parallel')
    expect(names(true)).toContain('parallel')
    expect(ownCommand('/parallel 3 Fix the cart', false)).toBeNull()
    expect(ownCommand('/parallel 3 Fix the cart', false, { parallel: true })).toEqual({
      name: 'parallel',
      rest: '3 Fix the cart',
    })
  })

  it('says each run in one line: state, branch, what it changed', () => {
    expect(
      runLine({
        number: 1,
        chat: 'th-1',
        provider: 'codex',
        state: 'needs_you',
        branch: 'harness/th-1',
        checkoutRemoved: false,
        result: { commits: 1, files: ['a.ts', 'b.ts'], fileCount: 2, uncommitted: true },
      }),
    ).toBe('1. needs you · harness/th-1 · 1 commit · 2 files · uncommitted work')
    expect(
      runLine({
        number: 2,
        provider: 'grok',
        state: 'failed',
        error: 'Grok is not installed.',
        checkoutRemoved: false,
      }),
    ).toBe('2. failed · Grok is not installed.')
    expect(
      groupLines({
        id: 'g',
        cwd: 'E:/work/shop',
        prompt: 'Keep the cart.',
        created: 1,
        runs: [
          {
            number: 1,
            provider: 'codex',
            state: 'done',
            branch: 'harness/a',
            checkoutRemoved: true,
            result: { commits: 0, files: [], fileCount: 0, uncommitted: false },
          },
        ],
      }),
    ).toBe(
      '1 runs of “Keep the cart.” from this folder:\n1. done · harness/a · 0 commits · 0 files · checkout removed',
    )
  })

  it('starts alike runs or one per named model, from the chat it was typed in, and brings up Runs', async () => {
    const setup = { agent: 'codex', model: 'gpt-5.5', effort: 'medium', mode: 'auto' } as const
    const models = [
      { id: 'gpt-5.5', name: 'GPT-5.5' },
      { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
    ]
    sent.length = 0
    asked.length = 0
    expect(
      await runParallel('3 Fix the cart', { cwd: 'E:/shop', setup, source: 'chat-1', models }),
    ).toBe('3 runs started. Follow them in Runs.')
    expect(sent[0]).toMatchObject({
      type: 'parallel.start',
      count: 3,
      prompt: 'Fix the cart',
      source: 'chat-1',
    })
    expect(sent[0]).not.toHaveProperty('models')
    expect(asked).toEqual(['runs'])

    expect(
      await runParallel('gpt-5.5,GPT-5.4-Mini Fix the cart', { cwd: 'E:/shop', setup, models }),
    ).toBe('2 runs started. Follow them in Runs.')
    expect(sent[1]).toMatchObject({ count: 2, models: ['gpt-5.5', 'gpt-5.4-mini'] })

    expect(await runParallel('gpt-9,gpt-5.5 Fix it', { cwd: 'E:/shop', setup, models })).toMatch(
      /^gpt-9: not a model of this agent\./,
    )
    expect(sent).toHaveLength(2)
  })
})
