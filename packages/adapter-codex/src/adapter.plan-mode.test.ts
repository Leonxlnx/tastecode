import { readFileSync } from 'node:fs'
import type { DomainEvent } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { CODEX_CAPABILITIES } from './capabilities.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'

const proc = vi.hoisted(() => ({ rpc: undefined as FakeCodexRpc | undefined }))

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!proc.rpc) throw new Error('fake Codex RPC was not installed')
      return proc.rpc
    }
  },
}))

/** `resumedMode`: the collaboration mode thread/resume reports (codex 0.166 sends it). */
function planAdapter(resumedMode?: 'plan' | 'default') {
  let turns = 0
  const rpc = new FakeCodexRpc((method) => {
    if (method === 'thread/start') return { thread: { id: 'thread-1' }, model: 'gpt-6.2' }
    if (method === 'thread/resume')
      return {
        thread: { id: 'thread-1', createdAt: 1_700_000_000 },
        model: 'gpt-6.2',
        ...(resumedMode
          ? {
              collaborationMode: {
                mode: resumedMode,
                settings: { model: 'gpt-6.2', reasoning_effort: null, developer_instructions: '' },
              },
            }
          : {}),
      }
    if (method === 'turn/start') return { turn: { id: `turn-${++turns}` } }
    return {}
  })
  proc.rpc = rpc
  const adapter = new CodexAdapter()
  const turnStarts = () =>
    rpc.calls
      .filter((call) => call.method === 'turn/start')
      .map((call) => call.params as Record<string, unknown>)
  return { adapter, rpc, turnStarts }
}

const PLAN = {
  mode: 'plan',
  settings: { model: 'gpt-6.2', reasoning_effort: null, developer_instructions: null },
}
const DEFAULT = { ...PLAN, mode: 'default' }

/** turn/start as codex 0.166 took it, and the thread settings it reported for it. */
const CAPTURED = readFileSync(
  new URL('./fixtures/plan-mode-codex-0.166.jsonl', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .map(
    (line) =>
      JSON.parse(line) as {
        dir: string
        frame: { method?: string; params?: Record<string, unknown> }
      },
  )

describe('Codex plan mode', () => {
  it('declares its own plan mode', () => {
    expect(CODEX_CAPABILITIES.plan).toBe('native')
  })

  it('asks for Plan mode in the shape codex 0.166 took, which keeps the sandbox it is given', async () => {
    const sent = CAPTURED.filter(({ frame }) => frame.method === 'turn/start')
    const reported = CAPTURED.filter(({ frame }) => frame.method === 'thread/settings/updated').map(
      ({ frame }) => frame.params!['threadSettings'] as Record<string, unknown>,
    )
    expect(
      reported.map((settings) => (settings['collaborationMode'] as { mode: string }).mode),
    ).toEqual(['plan', 'default'])
    // Plan mode left the sandbox as the thread had it: read-only only because it was asked for.
    expect(reported[0]!['sandboxPolicy']).toEqual({ type: 'readOnly', networkAccess: false })
    const { adapter, turnStarts } = planAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { approval: 'auto' })
      await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
      const ours = turnStarts()[0]!['collaborationMode'] as { settings: object }
      const theirs = sent[0]!.frame.params!['collaborationMode'] as { settings: object }
      expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).sort())
      expect(Object.keys(ours.settings).sort()).toEqual(Object.keys(theirs.settings).sort())
    } finally {
      await adapter.dispose()
    }
  })

  it('plans in the Plan collaboration mode and a read-only sandbox, then builds as before', async () => {
    const { adapter, turnStarts } = planAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { approval: 'auto' })
      await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
      await adapter.sendTurn(thread.id, 'Build it')
      await adapter.sendTurn(thread.id, 'And the docs')
      const [plan, build, after] = turnStarts()
      expect(plan).toMatchObject({
        collaborationMode: PLAN,
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      })
      expect(build).toMatchObject({
        collaborationMode: DEFAULT,
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'workspaceWrite' },
      })
      expect(after).not.toHaveProperty('collaborationMode')
      expect(after).toMatchObject({ sandboxPolicy: { type: 'workspaceWrite' } })
    } finally {
      await adapter.dispose()
    }
  })

  it('runs the plan on the model and effort the turn picked', async () => {
    const { adapter, turnStarts } = planAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { approval: 'full' })
      await adapter.sendTurn(thread.id, 'Plan it', [], {
        plan: true,
        model: 'gpt-6.3',
        effort: 'high',
      })
      expect(turnStarts()[0]).toMatchObject({
        model: 'gpt-6.3',
        effort: 'high',
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        collaborationMode: {
          mode: 'plan',
          settings: { model: 'gpt-6.3', reasoning_effort: 'high', developer_instructions: null },
        },
      })
    } finally {
      await adapter.dispose()
    }
  })

  it('never names a collaboration mode in a chat that does not plan', async () => {
    const { adapter, turnStarts } = planAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { approval: 'ask' })
      await adapter.sendTurn(thread.id, 'Work')
      await adapter.sendTurn(thread.id, 'More')
      for (const turn of turnStarts()) expect(turn).not.toHaveProperty('collaborationMode')
    } finally {
      await adapter.dispose()
    }
  })

  it('leaves Plan mode on the first turn after resuming a chat that planned last', async () => {
    const { adapter, turnStarts } = planAdapter('plan')
    try {
      await adapter.start()
      const thread = await adapter.resumeThread('thread-1', 'C:\\repo', { approval: 'auto' })
      await adapter.sendTurn(thread.id, 'Build it')
      expect(turnStarts()[0]).toMatchObject({ collaborationMode: DEFAULT })
    } finally {
      await adapter.dispose()
    }
  })

  it('goes back to Ask first, not to reading only, where the chat named no access level', async () => {
    const { adapter, turnStarts } = planAdapter()
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo')
      await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
      await adapter.sendTurn(thread.id, 'Build it')
      const [plan, build] = turnStarts()
      expect(plan).toMatchObject({ approvalPolicy: 'untrusted', collaborationMode: PLAN })
      expect(build).toMatchObject({ approvalPolicy: 'untrusted', collaborationMode: DEFAULT })
    } finally {
      await adapter.dispose()
    }
  })

  it('shows the plan item Codex completes as a plan', async () => {
    const { adapter, rpc } = planAdapter()
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      await adapter.start()
      const thread = await adapter.startThread('C:\\repo', { approval: 'ask' })
      const turnId = await adapter.sendTurn(thread.id, 'Plan it', [], { plan: true })
      const item = { type: 'plan', id: 'plan-1', text: '# Add a README\n\n1. Write it' }
      rpc.emitNotification('item/started', { item, threadId: thread.id, turnId, startedAtMs: 1 })
      rpc.emitNotification('item/completed', {
        item,
        threadId: thread.id,
        turnId,
        completedAtMs: 2,
      })
      const plans = events.flatMap((event) =>
        event.type === 'item.completed' && event.item.type === 'plan' ? [event.item] : [],
      )
      expect(plans).toEqual([
        expect.objectContaining({ id: 'plan-1', text: '# Add a README\n\n1. Write it' }),
      ])
    } finally {
      await adapter.dispose()
    }
  })
})
