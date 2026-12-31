import { describe, expect, it } from 'vitest'
import {
  BackgroundTaskSchema,
  SubagentSchema,
  ThreadBackgroundSchema,
  WORKFLOW_AGENTS_MAX,
} from './index.js'

describe('what is told of the work beside a chat', () => {
  it('reads what an older server says, which names no kind and no workflow', () => {
    const task = { threadId: 't', id: 'b1', description: 'pnpm dev', startedAt: 1 }
    expect(BackgroundTaskSchema.parse(task)).toEqual(task)
    const helper = { id: 'a1', name: 'Explore', state: 'running' }
    expect(SubagentSchema.parse(helper)).toEqual(helper)
    expect(ThreadBackgroundSchema.parse({ agents: 1, commands: 0, since: 1 })).toEqual({
      agents: 1,
      commands: 0,
      since: 1,
    })
  })

  it('carries a workflow with its phases and agents, and no more agents than a row can hold', () => {
    const agent = { id: '1', label: 'find:links', phase: 0, state: 'running', effort: 'high' }
    const helper = (agents: unknown[]) => ({
      id: 'w1',
      state: 'running',
      type: 'general-purpose',
      workflow: { name: 'check-pages', phases: ['Find'], agents, total: 1, ended: 0, failed: 0 },
    })
    expect(SubagentSchema.parse(helper([agent])).workflow?.agents).toEqual([agent])
    const many = Array.from({ length: WORKFLOW_AGENTS_MAX + 1 }, (_, i) => ({
      ...agent,
      id: `${i}`,
    }))
    expect(SubagentSchema.safeParse(helper(many)).success).toBe(false)
  })
})
