import type { DomainEvent, Item } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { ClaudeSubagents } from './subagents.js'
import { TaskCalls } from './task-kind.js'
import { WorkflowRun, workflowMeta } from './workflow.js'

const SCRIPT = `export const meta = {
  name: 'check-pages',
  description: 'Check every page of the app\\'s settings',
  phases: [
    { title: 'Find', detail: 'one agent for each page', name: 'x' },
    { title: 'Verify' },
    { title: 'Write' },
  ],
}
const pages = await agent('…', { label: 'find:pages' })
`

const agent = (index: number, more: object) => ({ type: 'workflow_agent', index, ...more })

describe('a workflow of Claude Code', () => {
  it('has its name, its words and its phases from its script, a phase never as the workflow', () => {
    expect(workflowMeta({ script: SCRIPT })).toEqual({
      name: 'check-pages',
      description: "Check every page of the app's settings",
      phases: ['Find', 'Verify', 'Write'],
    })
    expect(workflowMeta({ name: 'review' })).toEqual({ name: 'review', phases: [] })
    expect(workflowMeta({ script: 'const x = 1' })).toEqual({ phases: [] })
  })

  it('puts together what changed: each agent by its place, with its phase, model and result', () => {
    const run = new WorkflowRun(workflowMeta({ script: SCRIPT }))
    run.progress([
      { type: 'workflow_phase', index: 1, title: 'Find' },
      agent(1, { label: 'find:pages', phaseIndex: 1, phaseTitle: 'Find', state: 'start' }),
      agent(2, { label: 'find:forms', phaseTitle: 'Find', queuedAt: 5 }),
    ])
    expect(run.snapshot().agents).toEqual([
      { id: '1', label: 'find:pages', phase: 0, state: 'running' },
      { id: '2', label: 'find:forms', phase: 0, state: 'queued' },
    ])
    run.progress([
      agent(1, {
        state: 'progress',
        agentId: 'a1b2',
        model: 'claude-opus-5-6',
        startedAt: 10,
        toolCalls: 4,
        tokens: 900,
        lastToolName: 'Read',
        lastToolSummary: 'Settings.tsx',
        promptPreview: 'List every page.',
      }),
    ])
    expect(run.snapshot().agents?.[0]).toMatchObject({
      label: 'find:pages',
      phase: 0,
      state: 'running',
      model: 'claude-opus-5-6',
      toolUses: 4,
      doing: 'Read · Settings.tsx',
      task: 'List every page.',
      transcriptId: 'a1b2',
    })
    // Words of its own stand for themselves.
    run.progress([agent(1, { lastToolName: 'Read', lastToolSummary: 'Reading a.ts' })])
    expect(run.snapshot().agents?.[0]?.doing).toBe('Reading a.ts')
    run.progress([
      agent(1, { state: 'done', durationMs: 61_000, resultPreview: '12 pages' }),
      agent(2, { state: 'error', error: 'No answer' }),
      agent(3, { label: 'verify:1', phaseTitle: 'Verify', state: 'start' }),
    ])
    const { agents, ...counts } = run.snapshot()
    expect(counts).toEqual({
      name: 'check-pages',
      phases: ['Find', 'Verify', 'Write'],
      total: 3,
      ended: 2,
      failed: 1,
    })
    expect(agents?.[0]).toMatchObject({
      state: 'completed',
      durationMs: 61_000,
      summary: '12 pages',
    })
    expect(agents?.[0]).not.toHaveProperty('doing')
    expect(agents?.[1]).toMatchObject({ state: 'failed', summary: 'No answer' })
    expect(agents?.[2]).toMatchObject({ phase: 1, state: 'running' })
  })

  it('leaves out what it does not understand, and makes nothing up for it', () => {
    const run = new WorkflowRun({ phases: [] })
    run.progress([
      null,
      'text',
      { type: 'workflow_log', index: 0, message: 'hi' },
      agent(-1, { label: 'x' }),
      agent(4, { label: 7, model: {}, tokens: 'many', state: 'start' }),
    ])
    expect(run.snapshot()).toEqual({
      agents: [{ id: '4', state: 'running' }],
      total: 1,
      ended: 0,
      failed: 0,
    })
  })

  it('goes on with no one once it is over', () => {
    const one = () => {
      const run = new WorkflowRun({ phases: [] })
      run.progress([agent(1, { state: 'start' }), agent(2, { state: 'queued' })])
      return run
    }
    const well = one()
    well.end('completed')
    expect(well.snapshot().agents?.map((each) => each.state)).toEqual(['completed', 'interrupted'])
    const stopped = one()
    stopped.end('interrupted')
    expect(stopped.snapshot()).toMatchObject({ total: 2, ended: 2, failed: 0 })
    expect(stopped.snapshot().agents?.map((each) => each.state)).toEqual([
      'interrupted',
      'interrupted',
    ])
  })

  it('names no more agents than a row can hold, those at work and failed first, and counts all', () => {
    const run = new WorkflowRun({ phases: [] })
    run.progress(
      Array.from({ length: 260 }, (_, i) =>
        agent(i, { state: i === 3 ? 'error' : i === 5 ? 'start' : 'done' }),
      ),
    )
    const { agents, total, ended } = run.snapshot()
    expect(agents).toHaveLength(200)
    expect([total, ended]).toEqual([260, 259])
    expect(agents?.slice(0, 2).map((one) => one.id)).toEqual(['3', '5'])
  })

  it('stands on the row of its call, told at most every two seconds', () => {
    vi.useFakeTimers()
    try {
      const sent: Item[] = []
      const runs = new ClaudeSubagents((event: DomainEvent) => {
        if (event.type === 'item.completed') sent.push(event.item)
      })
      const task = (subtype: string, more: object) =>
        runs.onTaskMessage({ type: 'system', subtype, task_id: 'w1', ...more })
      runs.spawn('toolu_w', 'Workflow', {})
      runs.spawn('toolu_w', 'Workflow', { script: SCRIPT })
      runs.withSnapshot({ id: 'toolu_w-call', type: 'tool_call', status: 'completed' } as Item)
      task('task_started', { tool_use_id: 'toolu_w', workflow_name: 'check-pages' })
      vi.advanceTimersByTime(2_000)
      const before = sent.length
      for (let i = 0; i < 20; i += 1) {
        task('task_progress', { workflow_progress: [agent(i, { state: 'start' })] })
        vi.advanceTimersByTime(100)
      }
      expect(sent.length - before).toBeLessThanOrEqual(2)
      vi.advanceTimersByTime(2_000)
      expect(sent.at(-1)?.subagent).toMatchObject({
        name: 'Workflow',
        description: "Check every page of the app's settings",
        workflow: { name: 'check-pages', total: 20, ended: 0 },
      })
      task('task_notification', { status: 'stopped' })
      expect(sent.at(-1)?.subagent).toMatchObject({
        state: 'interrupted',
        workflow: { total: 20, ended: 20 },
      })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what a background task is', () => {
  it('knows its command and its call, also where the list has the words of the agent', () => {
    const calls = new TaskCalls()
    calls.called('toolu_1', 'Bash', { command: 'pnpm dev', description: 'Start the server' })
    calls.called('toolu_2', 'Monitor', { command: 'tail -f log', description: 'Errors' })
    expect(calls.facts('b1', 'local_bash')).toEqual({ kind: 'command' })
    const started = (task_id: string, tool_use_id: string) =>
      calls.started({ subtype: 'task_started', task_id, tool_use_id, task_type: 'local_bash' })
    expect(started('b1', 'toolu_1')).toBe(true)
    started('b2', 'toolu_2')
    expect(calls.facts('b1', 'local_bash')).toEqual({
      kind: 'command',
      command: 'pnpm dev',
      itemId: 'toolu_1-call',
    })
    expect(calls.facts('b2', 'local_bash')).toMatchObject({ kind: 'monitor' })
    expect(calls.facts('x', 'something_new')).toEqual({})
    expect(calls.started({ subtype: 'task_progress', task_id: 'b1' })).toBe(false)
  })
})
