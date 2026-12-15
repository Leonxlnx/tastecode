import { describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'

const proc = vi.hoisted(() => ({
  rpc: undefined as FakeCodexRpc | undefined,
  spawnArgs: [] as string[],
}))

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn((_command: string, args: string[]) => {
    proc.spawnArgs = args
    return { pid: 1 }
  }),
  StdioJsonRpc: class {
    constructor() {
      if (!proc.rpc) throw new Error('fake Codex RPC was not installed')
      return proc.rpc
    }
  },
}))

function promptAdapter() {
  const rpc = new FakeCodexRpc((method) => {
    if (method === 'thread/start') {
      return { thread: { id: 'thread-1' }, model: 'gpt-5.6' }
    }
    if (method === 'thread/resume') {
      return {
        thread: { id: 'thread-1', createdAt: 1_700_000_000 },
        model: 'gpt-5.6',
      }
    }
    if (method === 'turn/start') return { turn: { id: 'turn-1' } }
    return {}
  })
  proc.rpc = rpc
  proc.spawnArgs = []
  return { adapter: new CodexAdapter(), rpc, spawnArgs: () => proc.spawnArgs }
}

describe('Codex prompt transport', () => {
  it.each(['ask', 'auto'] as const)(
    'resumes and sends with %s access scoped to the selected project',
    async (approval) => {
      const { adapter, rpc } = promptAdapter()
      try {
        await adapter.start()
        const thread = await adapter.resumeThread('thread-1', 'C:\\parent\\project', { approval })
        await expect(adapter.sendTurn(thread.id, 'Hello')).resolves.toBe('turn-1')

        expect(rpc.calls.find((call) => call.method === 'thread/resume')?.params).toEqual({
          threadId: 'thread-1',
          cwd: 'C:\\parent\\project',
          excludeTurns: true,
          approvalPolicy: approval === 'ask' ? 'untrusted' : 'on-request',
          approvalsReviewer: 'user',
          sandbox: approval === 'ask' ? 'read-only' : 'workspace-write',
        })
        expect(rpc.calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({
          approvalPolicy: approval === 'ask' ? 'untrusted' : 'on-request',
          sandboxPolicy:
            approval === 'ask'
              ? { type: 'readOnly', networkAccess: false }
              : { type: 'workspaceWrite', writableRoots: [], networkAccess: false },
        })
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('keeps product-internal work out of provider history when requested', async () => {
    const { adapter, rpc } = promptAdapter()
    await adapter.start()
    await adapter.startThread('C:\\repo', { ephemeral: true })

    expect(rpc.calls.find((call) => call.method === 'thread/start')?.params).toMatchObject({
      ephemeral: true,
    })
    adapter.dispose()
  })

  it('keeps long unicode and multiline prompts in structured JSON-RPC input', async () => {
    const { adapter, rpc, spawnArgs } = promptAdapter()
    const text = ` Grüße 🧪\n${'x'.repeat(40_000)}`
    await adapter.start()
    const thread = await adapter.startThread('C:\\repo')
    // No flat request timeout: the adapter's progress-aware wait bounds the
    // start instead (adapter.thread-start.test.ts).
    expect(rpc.calls.find((call) => call.method === 'thread/start')?.timeoutMs).toBeUndefined()

    await adapter.sendTurn(thread.id, text)

    const turn = rpc.calls.find((call) => call.method === 'turn/start')
    expect(turn?.params).toMatchObject({
      threadId: 'thread-1',
      input: [{ type: 'text', text, text_elements: [] }],
    })
    expect(spawnArgs().join(' ')).not.toContain(text)
    adapter.dispose()
  })

  it('sends the active turn precondition when steering or interrupting', async () => {
    const { adapter, rpc } = promptAdapter()
    await adapter.start()
    const thread = await adapter.startThread('C:\\repo')
    rpc.emitNotification('turn/started', {
      threadId: thread.id,
      turn: { id: 'turn-live' },
    })

    await adapter.steer(thread.id, 'Change direction')
    await adapter.interrupt(thread.id)

    expect(rpc.calls.find((call) => call.method === 'turn/steer')?.params).toMatchObject({
      threadId: thread.id,
      expectedTurnId: 'turn-live',
    })
    expect(rpc.calls.find((call) => call.method === 'turn/interrupt')?.params).toEqual({
      threadId: thread.id,
      turnId: 'turn-live',
    })
    adapter.dispose()
  })

  it.each(['ask', 'auto', 'auto-review', 'full'] as const)(
    'applies %s to the next turn of an already-loaded chat',
    async (mode) => {
      const { adapter, rpc } = promptAdapter()
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { approval: 'full' })
      rpc.emitNotification('turn/started', {
        threadId: thread.id,
        turn: { id: 'turn-live' },
      })

      await adapter.setApproval(mode)

      // A settings change must not resume the loaded thread, start an empty
      // turn, or interrupt work already in progress.
      expect(rpc.calls.map((call) => call.method)).toEqual(['initialize', 'thread/start'])
      await adapter.sendTurn(thread.id, 'Continue')
      await adapter.sendTurn(thread.id, 'And continue again')
      const turns = rpc.calls.filter((call) => call.method === 'turn/start')
      expect(turns).toHaveLength(2)
      for (const turn of turns) {
        expect(turn.params).toMatchObject({
          approvalPolicy: mode === 'ask' ? 'untrusted' : mode === 'full' ? 'never' : 'on-request',
          approvalsReviewer: mode === 'auto-review' ? 'auto_review' : 'user',
          sandboxPolicy:
            mode === 'full'
              ? { type: 'dangerFullAccess' }
              : mode === 'ask'
                ? { type: 'readOnly', networkAccess: false }
                : {
                    type: 'workspaceWrite',
                    writableRoots: [],
                    networkAccess: false,
                    excludeTmpdirEnvVar: false,
                    excludeSlashTmp: false,
                  },
        })
      }
      adapter.dispose()
    },
  )

  it('uses the last selection when switching back from auto-review to ask first', async () => {
    const { adapter, rpc } = promptAdapter()
    await adapter.start()
    const thread = await adapter.resumeThread('thread-1', 'C:\\repo', { approval: 'full' })
    await adapter.setApproval('auto-review')
    await adapter.setApproval('ask')
    await adapter.sendTurn(thread.id, 'Continue')
    expect(rpc.calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    })
    adapter.dispose()
  })
})

describe('Codex live reasoning', () => {
  it('separates summary parts the way the completed item joins them', async () => {
    const { adapter, rpc } = promptAdapter()
    const deltas: string[] = []
    const logs: string[] = []
    adapter.on('event', (event) => {
      if (event.type === 'item.delta') deltas.push(event.textDelta)
    })
    adapter.on('log', (line) => logs.push(line))
    const ids = { threadId: 'thread-1', turnId: 'turn-1', itemId: 'reasoning-1' }
    try {
      await adapter.start()
      await adapter.startThread('C:\\repo')
      for (const [summaryIndex, delta] of ['**Plan**', '**Check**'].entries()) {
        rpc.emitNotification('item/reasoning/summaryPartAdded', { ...ids, summaryIndex })
        rpc.emitNotification('item/reasoning/summaryTextDelta', { ...ids, delta, summaryIndex })
      }
      rpc.emitNotification('item/plan/delta', { ...ids, itemId: 'plan-1', delta: '1. Read' })

      expect(deltas.join('')).toBe('**Plan**\n\n**Check**')
      expect(logs).toEqual([])
    } finally {
      await adapter.dispose()
    }
  })
})

describe('Codex token usage', () => {
  it('reports accounting first and then the context reading', async () => {
    const { adapter, rpc } = promptAdapter()
    const usage: unknown[] = []
    adapter.on('event', (event) => {
      if (event.type === 'usage.updated') usage.push(event.usage)
    })
    const breakdown = (totalTokens: number) => ({
      inputTokens: totalTokens - 1_000,
      cachedInputTokens: 0,
      outputTokens: 1_000,
      reasoningOutputTokens: 0,
      totalTokens,
    })
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo')
      rpc.emitNotification('thread/tokenUsage/updated', {
        threadId: thread.id,
        turnId: 'turn-1',
        tokenUsage: {
          total: breakdown(90_000),
          last: breakdown(30_000),
          modelContextWindow: 258_400,
        },
      })

      expect(usage).toEqual([
        expect.objectContaining({ totalTokens: 90_000, cumulative: true }),
        {
          model: 'gpt-5.6',
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 30_000,
          contextWindow: 258_400,
        },
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('says what the context held before a compaction on the reading after it', async () => {
    const { adapter, rpc } = promptAdapter()
    const readings: Array<[number, number | undefined]> = []
    adapter.on('event', (event) => {
      if (event.type === 'usage.updated' && event.usage.contextWindow)
        readings.push([event.usage.totalTokens, event.usage.compactedFrom])
    })
    const breakdown = (totalTokens: number) => ({
      inputTokens: totalTokens,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens,
    })
    const used = (threadId: string, last: number) =>
      rpc.emitNotification('thread/tokenUsage/updated', {
        threadId,
        turnId: 'turn-1',
        tokenUsage: {
          total: breakdown(900_000),
          last: breakdown(last),
          modelContextWindow: 258_400,
        },
      })
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo')
      used(thread.id, 231_000)
      // The item shape the adapter maps (map-item.ts); no live compaction frames are captured.
      rpc.emitNotification('item/completed', {
        threadId: thread.id,
        turnId: 'turn-2',
        completedAtMs: 1,
        item: { type: 'contextCompaction', id: 'compaction-1' },
      })
      used(thread.id, 18_500)
      expect(readings).toEqual([
        [231_000, undefined],
        [18_500, 231_000],
      ])
    } finally {
      await adapter.dispose()
    }
  })
})
