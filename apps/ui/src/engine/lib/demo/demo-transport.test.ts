import type { DataOf, DomainEvent } from '@harness/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DemoServer } from './demo-server.js'
import { DemoTransport } from './demo-transport.js'

const TIMING = { stepMs: 10, wordMs: 5, thinkingWordMs: 2, toolMs: 20 }

let transport: DemoTransport
let events: Array<DataOf<'thread.event'>>
let queues: Array<DataOf<'thread.queue'>>

beforeEach(async () => {
  vi.useFakeTimers()
  transport = new DemoTransport({ latencyMs: 1, timing: TIMING, platform: 'linux' })
  events = []
  queues = []
  transport.on('thread.event', (data) => events.push(data))
  transport.on('thread.queue', (data) => queues.push(data))
  transport.connect()
  await vi.advanceTimersByTimeAsync(1)
})

afterEach(() => {
  transport.close()
  transport.server.dispose()
  vi.useRealTimers()
})

/** Resolves a request while the fake clock runs, the way a socket reply arrives. */
async function call<T>(request: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(2)
  return request
}

async function newChat(provider: 'claude-code' | 'grok' = 'claude-code'): Promise<string> {
  const { projects } = await call(transport.request('projects.list', {}))
  const { threadId } = await call(
    transport.request('thread.start', { provider, workspacePath: projects[0]!.path }),
  )
  return threadId
}

function typesFor(threadId: string): string[] {
  return events
    .filter((entry) => entry.threadId === threadId)
    .map((entry) => entry.event.type)
    .filter((type) => type !== 'item.delta')
}

function completedTurn(threadId: string): Extract<DomainEvent, { type: 'turn.completed' }>[] {
  return events.flatMap((entry) =>
    entry.threadId === threadId && entry.event.type === 'turn.completed' ? [entry.event] : [],
  )
}

describe('DemoTransport', () => {
  it('keeps what it is asked to remember, and says why where there is no room', async () => {
    const ask = async () => {
      const threadId = await newChat()
      const sent = transport.request('thread.sendTurn', {
        threadId,
        text: 'Remember: no em dashes',
        clientSubmissionId: `local:${threadId}`,
      })
      await call(sent)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(completedTurn(threadId).map((event) => event.status)).toEqual(['completed'])
      return events.flatMap(({ threadId: of, event }) =>
        of === threadId && event.type === 'item.completed' ? [event.item] : [],
      )
    }
    const kept = (await ask()).find((item) => item.type === 'notice')
    expect(kept).toMatchObject({
      text: 'Remembered for this project: No em dashes',
      memory: { text: 'No em dashes' },
    })

    transport.close()
    transport.server.dispose()
    transport = new DemoTransport({
      latencyMs: 1,
      timing: TIMING,
      platform: 'linux',
      memories: 'full',
    })
    transport.on('thread.event', (data) => events.push(data))
    transport.connect()
    await vi.advanceTimersByTimeAsync(1)
    const refused = await ask()
    expect(refused.some((item) => item.type === 'notice')).toBe(false)
    expect(refused.find((item) => item.type === 'tool_call')?.text).toContain(
      'Not kept: There is room for 20',
    )
  })

  it('keeps nothing for a project in a chat that has none', async () => {
    const { path } = await call(transport.request('projects.createChatFolder', {}))
    const { threadId: chat } = await call(
      transport.request('thread.start', { provider: 'claude-code', workspacePath: path }),
    )
    const ask = async (text: string) => {
      await call(transport.request('thread.sendTurn', { threadId: chat, text }))
      await vi.advanceTimersByTimeAsync(5_000)
      return events.flatMap(({ threadId, event }) =>
        threadId === chat && event.type === 'item.completed' && event.item.memory
          ? [event.item.text]
          : [],
      )
    }
    expect(await ask('Remember: no em dashes')).toEqual([])
    expect(await ask('Remember: in every project, no em dashes')).toEqual([
      'Remembered for every project: No em dashes',
    ])
  })

  it('streams a sent prompt word by word through the normal turn events', async () => {
    const threadId = await newChat()
    const sent = await call(
      transport.request('thread.sendTurn', {
        threadId,
        text: 'Make the sidebar quieter',
        clientSubmissionId: 'local:prompt-1',
      }),
    )
    expect(sent).toMatchObject({ queued: false })
    await vi.advanceTimersByTimeAsync(10_000)

    const types = typesFor(threadId)
    expect(types[0]).toBe('turn.started')
    expect(types.at(-1)).toBe('turn.completed')
    expect(types).toContain('item.started')
    expect(completedTurn(threadId).map((event) => event.status)).toEqual(['completed'])

    const items = events.flatMap((entry) =>
      entry.event.type === 'item.completed' && entry.threadId === threadId
        ? [entry.event.item]
        : [],
    )
    expect(items[0]).toMatchObject({ id: 'local:prompt-1', role: 'user' })
    expect(items.some((item) => item.type === 'tool_call')).toBe(true)
    const answer = items.find((item) => item.role === 'assistant')!
    expect(answer.phase).toBe('final_answer')
    const deltas = events.flatMap((entry) =>
      entry.event.type === 'item.delta' && entry.event.itemId === answer.id
        ? [entry.event.textDelta]
        : [],
    )
    expect(deltas.length).toBeGreaterThan(20)
    expect(deltas.join('')).toBe(answer.text)
    expect(answer.text).toContain('Make the sidebar quieter')

    // Every push carries the next position in the chat's log, as history replays it.
    const seqs = events.filter((entry) => entry.threadId === threadId).map((entry) => entry.seq)
    expect(seqs).toEqual(seqs.map((_, index) => index + 1))
    const history = await call(transport.request('thread.history', { threadId }))
    expect(history.running).toBe(false)
    expect(history.events.length).toBe(seqs.length)
  })

  it('stops a streaming turn and keeps what arrived so far', async () => {
    const threadId = await newChat()
    await call(transport.request('thread.sendTurn', { threadId, text: 'Write a long answer' }))
    await vi.advanceTimersByTimeAsync(400)
    expect(transport.server.isRunning(threadId)).toBe(true)

    await call(transport.request('thread.interrupt', { threadId }))
    expect(transport.server.isRunning(threadId)).toBe(false)
    expect(completedTurn(threadId).map((event) => event.status)).toEqual(['interrupted'])
    const count = events.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(events.length).toBe(count)

    const started = events.flatMap((entry) =>
      entry.event.type === 'item.started' && entry.threadId === threadId
        ? [entry.event.item.id]
        : [],
    )
    const completed = new Set(
      events.flatMap((entry) =>
        entry.event.type === 'item.completed' && entry.threadId === threadId
          ? [entry.event.item.id]
          : [],
      ),
    )
    expect(started.every((id) => completed.has(id))).toBe(true)
  })

  it('queues a prompt sent during a turn and starts it after that turn', async () => {
    const threadId = await newChat('grok')
    await call(transport.request('thread.sendTurn', { threadId, text: 'First' }))
    const queued = await call(
      transport.request('thread.sendTurn', { threadId, text: 'Second', clientSubmissionId: 'q-2' }),
    )
    expect(queued).toMatchObject({ queued: true, queuedTurn: { id: 'q-2', text: 'Second' } })
    expect(queues.at(-1)).toMatchObject({ threadId, items: [{ id: 'q-2' }], canSteer: false })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(completedTurn(threadId).map((event) => event.status)).toEqual(['completed', 'completed'])
    expect(queues.at(-1)).toMatchObject({ threadId, items: [] })
  })

  it('steers a queued prompt into the running turn', async () => {
    const threadId = await newChat('claude-code')
    await call(transport.request('thread.sendTurn', { threadId, text: 'First' }))
    await call(
      transport.request('thread.sendTurn', {
        threadId,
        text: 'Use tokens',
        clientSubmissionId: 's-1',
      }),
    )
    await call(transport.request('thread.steerQueuedTurn', { threadId, queuedTurnId: 's-1' }))
    expect(queues.at(-1)).toMatchObject({ threadId, items: [], canSteer: true })

    await vi.advanceTimersByTimeAsync(20_000)
    const turns = completedTurn(threadId)
    expect(turns).toHaveLength(1)
    const steered = events.find(
      (entry) => entry.event.type === 'item.completed' && entry.event.item.id === 's-1',
    )
    expect(steered?.event).toMatchObject({ item: { role: 'user', turnId: turns[0]!.turnId } })
  })

  it('answers every startup read with data the protocol accepts', async () => {
    const { projects } = await call(transport.request('projects.list', {}))
    expect(projects.length).toBeGreaterThan(1)
    const { providers } = await call(transport.request('providers.list', {}))
    expect(providers.map((status) => status.id)).toEqual(['claude-code', 'codex', 'grok'])
    for (const { id } of providers) {
      const { models } = await call(transport.request('models.list', { provider: id }))
      expect(models.some((model) => model.isDefault)).toBe(true)
      await expect(call(transport.request('auth.status', { provider: id }))).resolves.toMatchObject(
        { signedIn: true },
      )
      await call(transport.request('usage.summary', { provider: id }))
      await call(
        transport.request('commands.list', { provider: id, projectPath: projects[0]!.path }),
      )
      await call(transport.request('skills.list', { provider: id, projectPath: projects[0]!.path }))
      await call(transport.request('mcp.list', { provider: id, projectPath: projects[0]!.path }))
    }
    for (const session of projects.flatMap((project) => project.sessions)) {
      const history = await call(transport.request('thread.history', { threadId: session.id }))
      expect(history.events.at(-1)?.event.type).toBe('turn.completed')
    }
    await call(transport.request('usage.history', { range: '30d' }))
    const totals = await call(transport.request('profile.stats', {}))
    expect(totals.days.length).toBeGreaterThan(0)
    const { chats } = await call(transport.request('chatImport.scan', {}))
    expect(chats.length).toBeGreaterThan(0)
    const { schedules } = await call(transport.request('schedules.list', {}))
    expect(schedules.length).toBeGreaterThan(0)
    await call(transport.request('backgroundModel.settings', {}))
    await call(transport.request('accounts.list', {}))
    // A method the sandbox does not model answers when its reply is empty.
    await expect(
      call(transport.request('thread.close', { threadId: projects[0]!.sessions[0]!.id })),
    ).resolves.toEqual({})
  })

  // It said so only for chats it streams itself, so the window ended the arranged ones: a chat
  // that asked read "Not allowed", and Waiting had no Allow and Deny.
  it('says a chat that asks or works is running, until it is answered', async () => {
    const server = new DemoServer({ chats: 'busy', platform: 'linux', push: () => {} })
    const running = async (threadId: string) =>
      (await server.handle('thread.history', { threadId }))?.running
    expect(await running('demo-sidebar-audit')).toBe(true)
    expect(await running('demo-transcript-jump')).toBe(true)
    await server.handle('thread.respondToApproval', {
      threadId: 'demo-sidebar-audit',
      approvalId: 'demo-busy-approval',
      decision: 'deny',
    })
    expect(await running('demo-sidebar-audit')).toBe(false)
    server.dispose()
  })

  it('fails requests still waiting when it closes, like the socket transport', async () => {
    const pending = transport.request('providers.list', {})
    transport.close()
    await expect(pending).rejects.toThrow('closed')
    await expect(transport.request('providers.list', {})).rejects.toThrow('closed')
  })
})

describe('the scenes', () => {
  const play = async (text: string) => {
    const threadId = await newChat()
    await call(transport.request('thread.sendTurn', { threadId, text }))
    return threadId
  }

  it('waits for the answer to its ask, then goes on', async () => {
    const threadId = await play('approve: go')
    await vi.advanceTimersByTimeAsync(5_000)
    const asked = events.find((entry) => entry.event.type === 'approval.requested')?.event
    expect(asked).toBeDefined()
    expect(completedTurn(threadId)).toEqual([])
    const approvalId = asked!.type === 'approval.requested' ? asked!.request.id : ''
    await call(
      transport.request('thread.respondToApproval', {
        threadId,
        approvalId,
        decision: 'approve',
      }),
    )
    await vi.advanceTimersByTimeAsync(5_000)
    expect(completedTurn(threadId).map((turn) => turn.status)).toEqual(['completed'])
  })

  it('ends a failing turn as failed', async () => {
    const threadId = await play('fail: go')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(completedTurn(threadId).map((turn) => turn.status)).toEqual(['failed'])
  })

  it('hands over all of a text that comes in bursts', async () => {
    const threadId = await play('bursts: go')
    await vi.advanceTimersByTimeAsync(120_000)
    const said = events
      .filter((entry) => entry.threadId === threadId && entry.event.type === 'item.delta')
      .map((entry) => (entry.event.type === 'item.delta' ? entry.event.textDelta : ''))
      .join('')
    expect(said).toContain('I will start with the storage layer and its tests.')
    expect(completedTurn(threadId)).toHaveLength(1)
  })
})

it('has the accounts it was asked for, each with its sign-in and its limits', async () => {
  const many = new DemoTransport({ latencyMs: 1, timing: TIMING, platform: 'linux', accounts: 3 })
  many.connect()
  const { accounts } = await call(many.request('accounts.list', { provider: 'claude-code' }))
  expect(accounts.map((one) => one.id)).toEqual(['default', 'work', 'studio'])
  const account = { provider: 'claude-code', accountId: 'studio' } as const
  await expect(call(many.request('auth.status', account))).resolves.toMatchObject({
    signedIn: true,
    email: 'studio@example.com',
  })
  const { limits } = await call(many.request('usage.summary', account))
  expect(limits).toMatchObject([{ usedPercent: 100 }])
  many.close()
  many.server.dispose()
})
