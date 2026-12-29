import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRuntime } from './adapters.js'
import { endLeftOverAgents, leftOverAgentsEnded } from './left-over-agents.js'

const adapters = vi.hoisted(() => ({ providerRuntime: vi.fn() }))
vi.mock('./adapters.js', () => adapters)

const { providerRuntime } = await import('./runtime-loader.js')

afterEach(async () => {
  endLeftOverAgents('data', async () => ({}))
  await leftOverAgentsEnded()
  vi.restoreAllMocks()
})

const pause = () => new Promise((resolve) => setImmediate(resolve))
const options = {} as Parameters<ProviderRuntime['start']>[1]

describe('agents an earlier server left running', () => {
  it('are gone before a chat starts or goes on, while models are listed at once', async () => {
    const calls: string[] = []
    const opened = async (what: string) => {
      calls.push(what)
      return {} as Awaited<ReturnType<ProviderRuntime['start']>>
    }
    adapters.providerRuntime.mockReturnValue({
      start: () => opened('start'),
      resume: () => opened('resume'),
      fork: () => opened('fork'),
      listModels: async () => {
        calls.push('listModels')
        return []
      },
    } satisfies ProviderRuntime)
    const ending = Promise.withResolvers<object>()
    endLeftOverAgents('data', () => ending.promise)

    const runtime = providerRuntime('codex', () => {})
    const sessions = [
      runtime.start('/repo', options),
      runtime.resume!('thread', '/repo', options),
      runtime.fork!('/repo', { providerSessionId: 'saved' }, options),
    ]
    await runtime.listModels()
    await pause()
    expect(calls).toEqual(['listModels'])

    ending.resolve({})
    await Promise.all(sessions)
    expect(calls).toEqual(['listModels', 'start', 'resume', 'fork'])
  })

  it('are looked for once more when Windows did not say in time what runs', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const look = vi.fn(async () => (look.mock.calls.length > 1 ? {} : { unread: true as const }))
    endLeftOverAgents('data', look)
    await leftOverAgentsEnded()
    expect(look).toHaveBeenCalledTimes(2)
    expect(said).not.toHaveBeenCalled()

    endLeftOverAgents('data', async () => ({ unread: true }))
    await leftOverAgentsEnded()
    expect(said).toHaveBeenCalledWith(
      '[server] ending the agents of an earlier run failed: the running programs could not be read',
    )
  })

  it('do not keep chats from starting when ending them fails', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    endLeftOverAgents('data', () => Promise.reject(new Error('no answer')))
    await expect(leftOverAgentsEnded()).resolves.toBeUndefined()
    expect(said).toHaveBeenCalledWith(
      '[server] ending the agents of an earlier run failed: no answer',
    )
  })
})
