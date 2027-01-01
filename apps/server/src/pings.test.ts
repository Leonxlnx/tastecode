import {
  UNTIL_PROMPT_PREFIX,
  type ApprovalRequest,
  type DomainEvent,
  type PingOutcome,
} from '@harness/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentToolsEndpoint, type AgentToolsBroker } from './agent-tools-mcp.js'
import { AppCommandCoordinator, AppCommandError } from './app-commands.js'
import { needsNoYes, PING_EVERY_MS, Pings, pingWords } from './pings.js'

const wrote = (id: string): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId: 't',
    type: 'message',
    role: 'user',
    status: 'completed',
    text: 'Go on',
    createdAt: 1,
  },
})
const ended = { type: 'turn.completed', turnId: 't', status: 'interrupted' } as const

describe('the words of a ping', () => {
  it('are plain text on one line, no longer than a notification shows', () => {
    expect(pingWords(' **Ready**:\n\tthe `build` is\u0007 [here](http://127.0.0.1:1) ')).toBe(
      'Ready: the build is here',
    )
    expect(pingWords('safe\u202e txt.exe')).toBe('safe txt.exe')
    const long = pingWords('word '.repeat(500))
    expect(long.length).toBeLessThanOrEqual(160)
    expect(long).toMatch(/word…$/)
    expect(pingWords(' \n ** ')).toBe('')
  })

  it('leave no markup to a system that would draw it, and are none where nothing is seen', () => {
    expect(
      pingWords('<b>Done</b><br/><a href="http://127.0.0.1:1">look</a> <img src="file:///x">'),
    ).toBe('Done look')
    expect(pingWords('Up <<b>img src="file:///x">')).toBe('Up')
    expect(pingWords('<<b>b>'.repeat(600) + 'x').length).toBeLessThanOrEqual(160)
    expect(pingWords('a < b, c > d, Map<string, number>')).toBe('a < b, c > d, Map<string, number>')
    expect(pingWords('\u200b\u2060\ufeff')).toBe('')
    expect(pingWords('\u{1f469}\u200d\u{1f4bb} done')).toBe('\u{1f469}\u200d\u{1f4bb} done')
  })
})

describe('how often a chat pings', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const start = (outcome: PingOutcome = 'shown') => {
    const deliver = vi.fn(async () => outcome)
    return { deliver, pings: new Pings(deliver) }
  }

  it('is once a minute, and the newest of those that waited goes then', async () => {
    const { deliver, pings } = start()
    await expect(pings.ping('a', { message: 'One', why: 'ready' })).resolves.toMatchObject({
      outcome: 'shown',
    })
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(pings.ping('a', { message: 'Two', why: 'ready' })).resolves.toEqual({
      outcome: 'later',
      note: expect.stringContaining('in 40 s'),
    })
    await pings.ping('a', { message: 'Three', why: 'needs' })
    // Another chat has a minute of its own.
    await pings.ping('b', { message: 'Other', why: 'ready' })
    expect(deliver).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(deliver).toHaveBeenCalledTimes(3)
    expect(deliver).toHaveBeenLastCalledWith('a', { text: 'Three', why: 'needs' })
    // And from there the next minute counts.
    await expect(pings.ping('a', { message: 'Four', why: 'ready' })).resolves.toMatchObject({
      outcome: 'later',
    })
  })

  it('does not say the same twice, whichever tool it came from', async () => {
    const { deliver, pings } = start()
    await Promise.all([
      pings.ping('a', { message: 'It is up.', why: 'ready' }),
      expect(pings.ping('a', { message: '**It is up.**', why: 'ready' })).resolves.toMatchObject({
        outcome: 'repeated',
      }),
    ])
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS)
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('takes no minute for one that reached nobody', async () => {
    const { deliver, pings } = start('watching')
    await expect(pings.ping('a', { message: 'One', why: 'ready' })).resolves.toEqual({
      outcome: 'watching',
      note: expect.stringContaining('looking at this chat'),
    })
    await pings.ping('a', { message: 'One', why: 'ready' })
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it('drops what waits once the person wrote in the chat', async () => {
    const { deliver, pings } = start()
    await pings.ping('a', { message: 'One', why: 'ready' })
    await pings.ping('a', { message: 'Two', why: 'ready' })
    pings.heard('a', wrote('local:1'))
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS)
    expect(deliver).toHaveBeenCalledOnce()
    await pings.ping('a', { message: 'Three', why: 'ready' })
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it('is not started anew by a prompt the app sends on by itself', async () => {
    const { deliver, pings } = start()
    await pings.ping('a', { message: 'One', why: 'ready' })
    await pings.ping('a', { message: 'Two', why: 'ready' })
    pings.heard('a', wrote(`${UNTIL_PROMPT_PREFIX}1`))
    await pings.ping('a', { message: 'Three', why: 'ready' })
    expect(deliver).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS)
    expect(deliver).toHaveBeenLastCalledWith('a', { text: 'Three', why: 'ready' })
  })

  it.each<[string, DomainEvent, number]>([
    ['stopped the turn', { ...ended, stoppedByUser: true }, 1],
    ['answered a question', { type: 'user_input.resolved', id: 'q' }, 1],
    ['did nothing, and the turn ended', ended, 2],
    ['let a question wait', { type: 'user_input.resolved', id: 'q', by: 'wait' }, 2],
  ])('calls nobody later who %s, and keeps to its minute', async (_what, event, calls) => {
    const { deliver, pings } = start()
    await pings.ping('a', { message: 'One', why: 'ready' })
    await pings.ping('a', { message: 'Two', why: 'needs' })
    pings.heard('a', event)
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS / 2)
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS / 2)
    expect(deliver).toHaveBeenCalledTimes(calls)
  })

  it('still holds right after a stop', async () => {
    const { deliver, pings } = start()
    await pings.ping('a', { message: 'One', why: 'ready' })
    pings.heard('a', { ...ended, stoppedByUser: true })
    await expect(pings.ping('a', { message: 'Two', why: 'ready' })).resolves.toMatchObject({
      outcome: 'later',
    })
    expect(deliver).toHaveBeenCalledOnce()
  })
})

describe('the windows a ping goes to', () => {
  const windows = (answers: Record<string, PingOutcome>, shows: Record<string, string[]> = {}) => {
    const asked: string[] = []
    const coordinator: AppCommandCoordinator<{ name: string }> = new AppCommandCoordinator(
      (client, { commandId }) => {
        asked.push(client.name)
        queueMicrotask(() =>
          coordinator.complete(client, { commandId, ok: true, ping: answers[client.name]! }),
        )
      },
    )
    for (const name of Object.keys(answers))
      coordinator.setCapability({ name }, true, shows[name] ?? [])
    return { coordinator, asked }
  }
  const ping = { text: 'It is up.', why: 'ready' as const }

  it('are all of them, and the best word counts', async () => {
    const { coordinator, asked } = windows({ page: 'blocked', app: 'shown' })
    await expect(coordinator.ping('a', ping)).resolves.toBe('shown')
    expect(asked).toEqual(['page', 'app'])
  })

  it('are no others when the person looks at the chat in one', async () => {
    const { coordinator, asked } = windows({ app: 'shown', page: 'watching' }, { page: ['a'] })
    await expect(coordinator.ping('a', ping)).resolves.toBe('watching')
    expect(asked).toEqual(['page'])
  })

  it('may be none, or none that answers, which the agent is told', async () => {
    await expect(windows({}).coordinator.ping('a', ping)).rejects.toThrow(/^Not sent: no .* window/)
    const silent = new AppCommandCoordinator(() => {}, 1, 1, 1)
    silent.setCapability({}, true)
    await expect(silent.ping('a', ping)).rejects.toThrow('window did not answer')
  })
})

it('asks nobody for a yes to the app’s own ping and memory, and to nothing else', () => {
  const ask = (reason: string, kind = 'permissions') =>
    ({ id: '1', kind, reason }) as ApprovalRequest
  expect(needsNoYes(ask('mcp__tastecode__ping_user\n{"message":"Hi"}'))).toBe(true)
  expect(needsNoYes(ask('tastecode.ping_user'))).toBe(true)
  expect(needsNoYes(ask('mcp__tastecode__remember\n{"text":"No em dashes"}'))).toBe(true)
  expect(needsNoYes(ask('mcp__other__ping_user\n{}'))).toBe(false)
  expect(needsNoYes(ask('mcp__memory__remember\n{}'))).toBe(false)
  expect(needsNoYes(ask('mcp__tastecode__start_thread\nmcp__tastecode__ping_user'))).toBe(false)
  expect(needsNoYes(ask('mcp__tastecode__ping_user', 'command'))).toBe(false)
  // A plan's words are the agent's own, and a yes to them lets it build.
  const plan = { ...ask('mcp__tastecode__ping_user\n1. Delete it'), path: 'Exit plan mode' }
  expect(needsNoYes(plan)).toBe(false)
})

describe('the tool', () => {
  const endpoints: AgentToolsEndpoint[] = []
  afterEach(async () => {
    await Promise.all(endpoints.splice(0).map((endpoint) => endpoint.close()))
  })

  async function open(
    ping?: ConstructorParameters<typeof AgentToolsEndpoint>[7],
    subagent = false,
  ) {
    const none = undefined
    const broker = {} as AgentToolsBroker
    const endpoint = new AgentToolsEndpoint(broker, none, none, none, none, none, none, ping)
    endpoints.push(endpoint)
    const grant = endpoint.grant({ subagent })
    grant.bind('chat-1')
    const url = await endpoint.url()
    return async (method: string, params: unknown = {}) => {
      const reply = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: grant.authorization },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return JSON.stringify(((await reply.json()) as { result: unknown }).result)
    }
  }
  const call = { name: 'ping_user', arguments: { message: 'Which one?', why: 'needs_user' } }

  it('pings for the calling chat, and hands the agent the answer', async () => {
    const ping = vi.fn(async () => ({ outcome: 'shown' as const, note: 'It is shown.' }))
    const rpc = await open(ping)
    expect(await rpc('tools/list')).toContain('"ping_user"')
    expect(await rpc('initialize')).toContain('Use ping_user')
    expect(await rpc('tools/call', call)).toContain('"It is shown."')
    expect(ping).toHaveBeenCalledExactlyOnceWith(
      { threadId: 'chat-1' },
      { message: 'Which one?', why: 'needs' },
    )
    const empty = { ...call, arguments: { message: ' ** ', why: 'ready' } }
    expect(await rpc('tools/call', empty)).toContain('say in one short line')
    ping.mockRejectedValue(new AppCommandError('Not sent: no window is open.'))
    expect(await rpc('tools/call', call)).toContain('Not sent: no window is open.')
  })

  it('is not there for a sub-agent, nor without a window to ping from', async () => {
    const ping = vi.fn(async () => ({ outcome: 'shown' as const, note: '' }))
    for (const rpc of [await open(ping, true), await open()]) {
      expect(await rpc('tools/list')).not.toContain('ping_user')
      expect(await rpc('initialize')).not.toContain('ping_user')
      expect(await rpc('tools/call', call)).toContain('Unknown tool: ping_user')
    }
    expect(ping).not.toHaveBeenCalled()
  })
})
