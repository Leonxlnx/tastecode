import { methods } from '@harness/contracts'
import type { ChatSetup, HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every answer against the real protocol, so
// what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { MethodName } from '../core/dev'
import type { RunSetup } from '../chat/service'
import { createParallelService, PARALLEL_WORDS } from './service'

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

const SETUP: ChatSetup = { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' }
const RUN: RunSetup = { provider: 'codex', model: 'gpt-5.5', effort: 'high', approval: 'ask' }

function engine(
  answers: Answers = {},
  runSetup: (setup: ChatSetup) => RunSetup | undefined = () => RUN,
) {
  const asked: Array<{ method: string; params: unknown }> = []
  const resolver: TestRequestResolver = (method, params) => {
    // What the engine asks must be what the server takes.
    methods[method].params.parse(params)
    asked.push({ method, params })
    const answer = answers[method]
    if (!answer) throw new Error(`unknown method: ${method}`)
    // And what it is told back is what the server could say.
    return methods[method].result.parse(answer(params as never))
  }
  const transport = new TestTransport(resolver)
  const told: HostMessage[] = []
  const service = createParallelService({
    connection: createConnection(transport),
    emit: (message) => told.push(message),
    runSetup,
    threadOf: (chat) => (chat === 'ui-1' ? 'th-1' : undefined),
  })
  const answered = async (count = 1) => {
    for (let i = 0; i < 50 && told.length < count; i++) await new Promise((r) => setTimeout(r, 0))
    return told
  }
  return { service, told, asked, answered }
}

const run = (position: number, over: Record<string, unknown> = {}) => ({
  position,
  provider: 'codex',
  model: 'gpt-5.5',
  threadId: `th-${position + 1}`,
  state: 'working',
  branch: `harness/th-${position + 1}`,
  baseCommit: 'a'.repeat(40),
  checkout: `E:/data/trees/th-${position + 1}`,
  checkoutRemoved: false,
  result: { commits: 0, changedFiles: [], changedFileCount: 0, uncommitted: false },
  ...over,
})

const group = (runs: object[]) => ({
  id: 'g1',
  projectPath: 'E:/work/shop',
  baseRef: 'main',
  prompt: 'Keep the cart.',
  approval: 'ask',
  createdAt: 5,
  runs,
})

describe('parallel runs in the engine', () => {
  it('is off when the server is off or predates the feature', async () => {
    const off = engine({ 'runGroups.status': () => ({ enabled: false }) })
    off.service.handle({ type: 'parallel.status', id: 'a' })
    expect(await off.answered()).toEqual([{ type: 'parallel.state', id: 'a', enabled: false }])
    const old = engine({})
    old.service.handle({ type: 'parallel.status', id: 'b' })
    expect(await old.answered()).toEqual([{ type: 'parallel.state', id: 'b', enabled: false }])
    const on = engine({ 'runGroups.status': () => ({ enabled: true }) })
    on.service.handle({ type: 'parallel.status', id: 'c' })
    expect(await on.answered()).toEqual([{ type: 'parallel.state', id: 'c', enabled: true }])
  })

  it('starts that many runs with the chat box setup from its branch', async () => {
    const { service, asked, answered } = engine({
      'runGroups.start': () => ({ group: group([run(0), run(1), run(2)]) }),
    })
    service.handle({
      type: 'parallel.start',
      id: 's',
      cwd: 'E:/work/shop',
      prompt: 'Keep the cart.',
      count: 3,
      setup: SETUP,
      where: { base: 'main' },
    })
    const [message] = await answered()
    expect(asked).toEqual([
      {
        method: 'runGroups.start',
        params: {
          projectPath: 'E:/work/shop',
          prompt: 'Keep the cart.',
          baseRef: 'main',
          approval: 'ask',
          runs: [
            { provider: 'codex', model: 'gpt-5.5', effort: 'high' },
            { provider: 'codex', model: 'gpt-5.5', effort: 'high' },
            { provider: 'codex', model: 'gpt-5.5', effort: 'high' },
          ],
        },
      },
    ])
    expect(message).toMatchObject({
      type: 'parallel.started',
      id: 's',
      group: { id: 'g1', cwd: 'E:/work/shop', base: 'main', prompt: 'Keep the cart.' },
    })
    const runs = message?.type === 'parallel.started' ? message.group?.runs : undefined
    expect(runs?.map((one) => [one.number, one.chat, one.branch, one.state])).toEqual([
      [1, 'th-1', 'harness/th-1', 'working'],
      [2, 'th-2', 'harness/th-2', 'working'],
      [3, 'th-3', 'harness/th-3', 'working'],
    ])
  })

  it('refuses a count out of range, no folder and no agent before asking the server', async () => {
    for (const [count, cwd, setup, error] of [
      [0, 'E:/work/shop', () => RUN, PARALLEL_WORDS.count],
      [9, 'E:/work/shop', () => RUN, PARALLEL_WORDS.count],
      [2, '', () => RUN, PARALLEL_WORDS.folder],
      [2, 'E:/work/shop', () => undefined, PARALLEL_WORDS.agent],
    ] as const) {
      const { service, asked, answered } = engine({}, setup)
      service.handle({ type: 'parallel.start', id: 'x', cwd, prompt: 'p', count, setup: SETUP })
      expect(await answered()).toEqual([{ type: 'parallel.started', id: 'x', error }])
      expect(asked).toEqual([])
    }
  })

  it('lists a folder’s groups with states and results, and passes failures through', async () => {
    const { service, asked, answered } = engine({
      'runGroups.list': () => ({
        groups: [
          group([
            run(0, {
              state: 'done',
              result: {
                commits: 1,
                changedFiles: ['a.ts'],
                changedFileCount: 1,
                uncommitted: false,
              },
            }),
            run(1, { state: 'needs_you' }),
            {
              position: 2,
              provider: 'grok',
              state: 'failed',
              error: 'Grok is not installed.',
              checkoutRemoved: false,
            },
          ]),
        ],
      }),
    })
    service.handle({ type: 'parallel.list', id: 'l', cwd: 'E:/work/shop' })
    const [message] = await answered()
    expect(asked[0]).toEqual({ method: 'runGroups.list', params: { projectPath: 'E:/work/shop' } })
    service.handle({ type: 'parallel.list', id: 'l2', cwd: 'E:/work/shop', groups: ['g1'] })
    expect(asked[1]).toEqual({
      method: 'runGroups.list',
      params: { projectPath: 'E:/work/shop', groupIds: ['g1'] },
    })
    const runs = message?.type === 'parallel.groups' ? message.groups[0]?.runs : []
    expect(runs?.map((one) => one.state)).toEqual(['done', 'needs_you', 'failed'])
    expect(runs?.[0]?.result).toEqual({
      commits: 1,
      files: ['a.ts'],
      fileCount: 1,
      uncommitted: false,
    })
    expect(runs?.[2]).toMatchObject({ number: 3, error: 'Grok is not installed.' })
    expect(runs?.[2]?.chat).toBeUndefined()
  })

  it('removes one run checkout by its chat, with force only when asked', async () => {
    const removed = group([run(0, { checkout: undefined, checkoutRemoved: true }), run(1)])
    const { service, asked, answered } = engine({
      'runGroups.removeCheckout': () => ({ group: removed }),
    })
    service.handle({ type: 'parallel.remove', id: 'r', group: 'g1', chat: 'ui-1' })
    service.handle({ type: 'parallel.remove', id: 'r2', group: 'g1', chat: 'th-2', force: true })
    const told = await answered(2)
    expect(asked.map((one) => one.params)).toEqual([
      { groupId: 'g1', threadId: 'th-1' },
      { groupId: 'g1', threadId: 'th-2', force: true },
    ])
    const after = told[0]?.type === 'parallel.removed' ? told[0].group?.runs : []
    expect(after?.map((one) => one.checkoutRemoved)).toEqual([true, false])
    const refused = engine({
      'runGroups.removeCheckout': () => {
        throw new Error(
          'has uncommitted changes. Commit or discard them, then remove the session again.',
        )
      },
    })
    refused.service.handle({ type: 'parallel.remove', id: 'x', group: 'g1', chat: 'th-2' })
    expect(await refused.answered()).toEqual([
      {
        type: 'parallel.removed',
        id: 'x',
        error: 'has uncommitted changes. Commit or discard them, then remove the session again.',
      },
    ])
  })

  it('starts one run per named model and names the chat the prompt came from', async () => {
    const { service, asked, answered } = engine(
      {
        'runGroups.start': () => ({
          group: { ...group([run(0), run(1, { model: 'gpt-5.4' })]), sourceThreadId: 'th-1' },
        }),
      },
      (setup) => ({ ...RUN, model: setup.model }),
    )
    service.handle({
      type: 'parallel.start',
      id: 'm',
      cwd: 'E:/work/shop',
      prompt: 'Keep the cart.',
      count: 0,
      models: ['gpt-5.5', 'gpt-5.4'],
      setup: SETUP,
      source: 'ui-1',
    })
    const [message] = await answered()
    expect(asked[0]?.params).toMatchObject({
      runs: [
        { provider: 'codex', model: 'gpt-5.5' },
        { provider: 'codex', model: 'gpt-5.4' },
      ],
      sourceThreadId: 'th-1',
    })
    expect(message).toMatchObject({ type: 'parallel.started', group: { source: 'th-1' } })
  })

  it('stops a group and keeps one run, with the server words when it refuses', async () => {
    const { service, asked, told, answered } = engine({
      'runGroups.stop': () => ({
        group: group([run(0, { state: 'done' }), run(1, { state: 'stopped' })]),
      }),
      'runGroups.keep': (params: { threadId: string }) => {
        if (params.threadId === 'th-2') throw new Error('Some runs are still working.')
        return {
          group: {
            ...group([run(0, { state: 'done', checkoutRemoved: true, checkout: undefined })]),
            keptThreadId: 'th-1',
            keptAt: 9,
          },
        }
      },
    })
    service.handle({ type: 'parallel.stop', id: 'st', group: 'g1' })
    await answered(1)
    expect(told[0]).toMatchObject({ type: 'parallel.stopped', id: 'st' })
    const stopped = told[0]?.type === 'parallel.stopped' ? told[0].group : undefined
    expect(stopped?.runs.map((one) => one.state)).toEqual(['done', 'stopped'])
    service.handle({ type: 'parallel.keep', id: 'k1', group: 'g1', chat: 'ui-1' })
    await answered(2)
    expect(asked[1]).toEqual({
      method: 'runGroups.keep',
      params: { groupId: 'g1', threadId: 'th-1' },
    })
    expect(told[1]).toMatchObject({ type: 'parallel.kept', id: 'k1', group: { kept: 'th-1' } })
    service.handle({ type: 'parallel.keep', id: 'k2', group: 'g1', chat: 'th-2' })
    await answered(3)
    expect(told[2]).toMatchObject({ type: 'parallel.kept', id: 'k2' })
    expect(told[2]).toHaveProperty('error')
    expect(told[2]).not.toHaveProperty('group')
  })
})
