import type { DomainEvent } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { CODEX_INIT_PROMPT, codexCommandRequest, codexPromptCommand } from './commands.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'

const proc = vi.hoisted(() => ({
  rpc: undefined as FakeCodexRpc | undefined,
  /** The transport's failure callback: what a Codex process exit calls. */
  failure: undefined as ((error: Error) => void) | undefined,
}))

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor(_child: unknown, _name: string, options?: { onFailure?: (error: Error) => void }) {
      if (!proc.rpc) throw new Error('fake Codex RPC was not installed')
      proc.failure = options?.onFailure
      return proc.rpc
    }
  },
}))

const GOAL = {
  threadId: 'thread-1',
  objective: 'Ship the release',
  status: 'active',
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: 1,
  updatedAt: 1,
}

async function commandAdapter(
  onRequest: (method: string, rpc: FakeCodexRpc) => unknown = () => ({}),
) {
  const rpc: FakeCodexRpc = new FakeCodexRpc((method) => {
    if (method === 'thread/resume') {
      return { thread: { id: 'thread-1', createdAt: 1_700_000_000 }, model: 'gpt-5.6' }
    }
    if (method === 'turn/start') return { turn: { id: 'turn-1' } }
    if (method === 'thread/goal/set') return { goal: GOAL }
    if (method === 'thread/goal/get') return { goal: null }
    if (method === 'review/start')
      return { turn: { id: 'review-turn' }, reviewThreadId: 'thread-1' }
    return onRequest(method, rpc) as never
  })
  proc.rpc = rpc
  const adapter = new CodexAdapter()
  const events: DomainEvent[] = []
  adapter.on('event', (event: DomainEvent) => events.push(event))
  await adapter.start()
  await adapter.resumeThread('thread-1', 'C:\\project', {})
  return { adapter, rpc, events }
}

describe('Codex slash commands', () => {
  it('builds each command from the generated protocol shapes', () => {
    expect(codexCommandRequest('t', '/goal Ship it ')).toEqual({
      method: 'thread/goal/set',
      params: { threadId: 't', objective: 'Ship it', status: 'active' },
    })
    expect(codexCommandRequest('t', '/goal')).toEqual({
      method: 'thread/goal/get',
      params: { threadId: 't' },
    })
    expect(codexCommandRequest('t', '/goal clear')?.method).toBe('thread/goal/clear')
    expect(codexCommandRequest('t', '/goal pause')).toEqual({
      method: 'thread/goal/set',
      params: { threadId: 't', status: 'paused' },
    })
    expect(codexCommandRequest('t', '/compact')).toEqual({
      method: 'thread/compact/start',
      params: { threadId: 't' },
    })
    expect(codexCommandRequest('t', '/review')).toEqual({
      method: 'review/start',
      params: { threadId: 't', target: { type: 'uncommittedChanges' }, delivery: 'inline' },
    })
    expect(codexCommandRequest('t', '/review only the parser')?.params).toMatchObject({
      target: { type: 'custom', instructions: 'only the parser' },
    })
  })

  it('leaves other text, unknown commands and compaction instructions as typed', () => {
    expect(codexCommandRequest('t', 'please /goal x')).toBeUndefined()
    expect(codexCommandRequest('t', '/deploy now')).toBeUndefined()
    expect(codexCommandRequest('t', '/compact keep the API notes')).toBeUndefined()
    expect(codexCommandRequest('t', '/goalkeeper')).toBeUndefined()
  })

  it('sets a goal instead of sending the text and shows the answer as its own turn', async () => {
    const { adapter, rpc, events } = await commandAdapter()
    try {
      const turnId = await adapter.sendTurn('thread-1', '/goal Ship the release')
      expect(rpc.calls.some((call) => call.method === 'turn/start')).toBe(false)
      expect(rpc.calls.find((call) => call.method === 'thread/goal/set')?.params).toEqual({
        threadId: 'thread-1',
        objective: 'Ship the release',
        status: 'active',
      })
      await vi.waitFor(() => expect(events).toHaveLength(3))
      expect(events[0]).toMatchObject({ type: 'turn.started', turn: { id: turnId } })
      expect(events[1]).toMatchObject({
        type: 'item.completed',
        item: { turnId, role: 'assistant', text: 'Goal set (active): Ship the release' },
      })
      expect(events[2]).toEqual({ type: 'turn.completed', turnId, status: 'completed' })
    } finally {
      await adapter.dispose()
    }
  })

  it('says so when the chat has no goal', async () => {
    const { adapter, events } = await commandAdapter()
    try {
      await adapter.sendTurn('thread-1', '/goal')
      await vi.waitFor(() => expect(events).toHaveLength(3))
      expect(events[1]).toMatchObject({
        item: { text: 'This chat has no goal. Set one with /goal <objective>.' },
      })
    } finally {
      await adapter.dispose()
    }
  })

  it('returns the review turn the app-server started', async () => {
    const { adapter, rpc } = await commandAdapter()
    try {
      await expect(adapter.sendTurn('thread-1', '/review')).resolves.toBe('review-turn')
      expect(rpc.calls.some((call) => call.method === 'turn/start')).toBe(false)
    } finally {
      await adapter.dispose()
    }
  })

  it('returns the turn a compaction starts', async () => {
    const { adapter } = await commandAdapter((method, rpc) => {
      if (method === 'thread/compact/start') {
        queueMicrotask(() =>
          rpc.emitNotification('turn/started', {
            threadId: 'thread-1',
            turn: { id: 'compact-turn', items: [], status: 'inProgress', error: null },
          }),
        )
      }
      return {}
    })
    try {
      await expect(adapter.sendTurn('thread-1', '/compact')).resolves.toBe('compact-turn')
    } finally {
      await adapter.dispose()
    }
  })

  it('waits for a compaction that a busy computer starts late', async () => {
    const { adapter, rpc, events } = await commandAdapter()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const sent = adapter.sendTurn('thread-1', '/compact')
      await vi.advanceTimersByTimeAsync(40_000)
      rpc.emitNotification('turn/started', {
        threadId: 'thread-1',
        turn: { id: 'compact-turn', items: [], status: 'inProgress', error: null },
      })
      await expect(sent).resolves.toBe('compact-turn')
      expect(JSON.stringify(events)).not.toContain('reported no progress')
    } finally {
      vi.useRealTimers()
      await adapter.dispose()
    }
  })

  it('ends a compaction at once, without a made-up turn, when Codex exits before it starts', async () => {
    const { adapter, events } = await commandAdapter((method) => {
      // Codex accepts the compaction, then its process exits before turn/started.
      if (method === 'thread/compact/start')
        setTimeout(() => proc.failure?.(new Error('Codex exited')), 0)
      return {}
    })
    try {
      const sentAt = Date.now()
      await expect(adapter.sendTurn('thread-1', '/compact')).rejects.toThrow(
        'Codex disconnected while starting the turn',
      )
      // Before, it waited for the turn-start limit.
      expect(Date.now() - sentAt).toBeLessThan(3_000)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(events.some((event) => event.type === 'turn.started')).toBe(false)
    } finally {
      await adapter.dispose()
    }
  })

  it("sends /init as a normal turn with TasteCode's AGENTS.md prompt", async () => {
    expect(codexCommandRequest('t', '/init')).toBeUndefined()
    expect(codexPromptCommand('/init')).toBe(CODEX_INIT_PROMPT)
    expect(codexPromptCommand(' /INIT the server only ')).toBe(
      `${CODEX_INIT_PROMPT}\n\nFocus on: the server only`,
    )
    expect(codexPromptCommand('/initialize')).toBeUndefined()
    expect(codexPromptCommand('please /init')).toBeUndefined()
    const { adapter, rpc } = await commandAdapter()
    try {
      await expect(adapter.sendTurn('thread-1', '/init')).resolves.toBe('turn-1')
      await adapter.sendTurn('thread-1', '/init', ['C:\\a.txt'])
    } finally {
      await adapter.dispose()
    }
    const inputs = rpc.calls
      .filter((call) => call.method === 'turn/start')
      .map((call) => (call.params as { input: Array<{ type: string; text?: string }> }).input[0])
    expect(inputs[0]).toMatchObject({ type: 'text', text: CODEX_INIT_PROMPT })
    // With an attachment the words go to Codex as typed (not expanded), plus the attached path.
    expect(inputs[1]).toMatchObject({
      type: 'text',
      text: '/init\n\nAttached file paths:\n- "C:\\\\a.txt"',
    })
  })

  it('sends a command with attachments as typed text', async () => {
    const { adapter, rpc } = await commandAdapter()
    try {
      await expect(adapter.sendTurn('thread-1', '/review', ['C:\\a.txt'])).resolves.toBe('turn-1')
    } finally {
      await adapter.dispose()
    }
    expect(rpc.calls.some((call) => call.method === 'review/start')).toBe(false)
  })
})
