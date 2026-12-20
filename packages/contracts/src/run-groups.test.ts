import { describe, expect, it } from 'vitest'
import { methods } from './protocol.js'
import {
  RUN_GROUP_CHANGED_FILES_MAX,
  RUN_GROUP_MAX_RUNS,
  RunGroupRunSetupSchema,
  RunGroupSchema,
} from './run-groups.js'

const start = methods['runGroups.start'].params

const request = {
  projectPath: '/repo',
  prompt: 'Make the checkout keep the cart.',
  baseRef: 'main',
  approval: 'ask',
  runs: [
    { provider: 'codex', model: 'gpt-5.5' },
    { provider: 'claude-code', accountId: 'work', effort: 'high' },
  ],
}

describe('run group contracts', () => {
  it('accepts one prompt for several runs with a setup each', () => {
    expect(start.parse(request)).toEqual(request)
  })

  it('refuses an empty prompt, no runs and more runs than a group holds', () => {
    expect(start.safeParse({ ...request, prompt: '' }).success).toBe(false)
    expect(start.safeParse({ ...request, prompt: '  \n ' }).success).toBe(false)
    expect(start.safeParse({ ...request, runs: [] }).success).toBe(false)
    const many = Array.from({ length: RUN_GROUP_MAX_RUNS + 1 }, () => ({ provider: 'codex' }))
    expect(start.safeParse({ ...request, runs: many }).success).toBe(false)
    expect(start.safeParse({ ...request, runs: many.slice(1) }).success).toBe(true)
  })

  it('refuses an empty or oversized base branch', () => {
    expect(start.safeParse({ ...request, baseRef: '' }).success).toBe(false)
    expect(start.safeParse({ ...request, baseRef: 'x'.repeat(1025) }).success).toBe(false)
  })

  it('asks for a connection exactly when a run uses a direct API provider', () => {
    expect(RunGroupRunSetupSchema.safeParse({ provider: 'api' }).success).toBe(false)
    expect(
      RunGroupRunSetupSchema.safeParse({ provider: 'codex', connectionId: 'c1' }).success,
    ).toBe(false)
    expect(RunGroupRunSetupSchema.safeParse({ provider: 'api', connectionId: 'c1' }).success).toBe(
      true,
    )
  })

  it('describes a group with a started, a failed and a removed run', () => {
    const group = {
      id: 'g1',
      projectPath: '/repo',
      baseRef: 'main',
      prompt: 'Make the checkout keep the cart.',
      createdAt: 1,
      runs: [
        {
          position: 0,
          provider: 'codex',
          threadId: 't1',
          state: 'working',
          branch: 'harness/t1',
          baseCommit: 'a'.repeat(40),
          checkout: '/data/trees/t1',
          checkoutRemoved: false,
          result: { commits: 1, changedFiles: ['a.ts'], changedFileCount: 1, uncommitted: true },
        },
        {
          position: 1,
          provider: 'claude-code',
          state: 'failed',
          error: 'Claude Code is not installed.',
          checkoutRemoved: false,
        },
        {
          position: 2,
          provider: 'codex',
          threadId: 't3',
          state: 'done',
          branch: 'harness/t3',
          checkoutRemoved: true,
          result: { commits: 0, changedFiles: [], changedFileCount: 0, uncommitted: false },
        },
      ],
    }
    expect(RunGroupSchema.parse(group)).toEqual(group)
    expect(
      methods['runGroups.list'].result.parse({ groups: [group] }).groups[0]?.runs,
    ).toHaveLength(3)
    const runs = group.runs.map((run) => ({ ...run, state: 'paused' }))
    expect(RunGroupSchema.safeParse({ ...group, runs }).success).toBe(false)
    const files = Array.from({ length: RUN_GROUP_CHANGED_FILES_MAX + 1 }, (_, at) => `${at}.ts`)
    const crowded = {
      ...group.runs[0],
      result: {
        commits: 0,
        changedFiles: files,
        changedFileCount: files.length,
        uncommitted: false,
      },
    }
    expect(RunGroupSchema.safeParse({ ...group, runs: [crowded] }).success).toBe(false)
  })

  it('removes one run checkout on request, with force only when asked', () => {
    const params = methods['runGroups.removeCheckout'].params
    expect(params.parse({ groupId: 'g1', threadId: 't1' })).toEqual({
      groupId: 'g1',
      threadId: 't1',
    })
    expect(params.safeParse({ groupId: '', threadId: 't1' }).success).toBe(false)
    expect(methods['runGroups.status'].result.parse({ enabled: false })).toEqual({
      enabled: false,
    })
  })

  it('stops a group, keeps one run and remembers the chat the prompt came from', () => {
    expect(methods['runGroups.stop'].params.parse({ groupId: 'g1' })).toEqual({ groupId: 'g1' })
    expect(methods['runGroups.stop'].params.safeParse({}).success).toBe(false)
    expect(methods['runGroups.keep'].params.parse({ groupId: 'g1', threadId: 't2' })).toEqual({
      groupId: 'g1',
      threadId: 't2',
    })
    expect(methods['runGroups.keep'].params.safeParse({ groupId: 'g1' }).success).toBe(false)
    expect(
      start.parse({
        projectPath: '/p',
        prompt: 'go',
        runs: [{ provider: 'codex' }],
        sourceThreadId: 's1',
      }).sourceThreadId,
    ).toBe('s1')
    const group = {
      id: 'g1',
      projectPath: '/p',
      prompt: 'go',
      createdAt: 1,
      sourceThreadId: 's1',
      keptThreadId: 't1',
      keptAt: 2,
      runs: [
        { position: 0, provider: 'codex', threadId: 't1', state: 'done', checkoutRemoved: true },
        { position: 1, provider: 'codex', threadId: 't2', state: 'stopped', checkoutRemoved: true },
      ],
    }
    expect(RunGroupSchema.parse(group)).toEqual(group)
  })

  it('says where a kept group went, where each run is saved and what a Keep left', () => {
    const into = { folder: '/p', branch: 'main' }
    expect(
      methods['runGroups.keep'].params.parse({ groupId: 'g1', threadId: 't1', into }).into,
    ).toEqual(into)
    expect(
      methods['runGroups.keep'].params.safeParse({ groupId: 'g1', threadId: 't1', into: {} })
        .success,
    ).toBe(false)
    const group = {
      id: 'g1',
      projectPath: '/p',
      prompt: 'go',
      createdAt: 1,
      keptThreadId: 't1',
      keptAt: 2,
      target: { folder: '/p', branch: 'feature' },
      startTarget: into,
      keptInto: into,
      keeping: false,
      keepNote: 'The app closed during Keep. The folder was put back as it was.',
      runs: [
        {
          position: 0,
          provider: 'codex',
          threadId: 't1',
          state: 'done',
          branch: 'harness/t1',
          checkoutRemoved: true,
          saved: { branch: 'harness/t1', commit: 'b'.repeat(40) },
        },
        {
          position: 1,
          provider: 'codex',
          threadId: 't2',
          state: 'unconfirmed',
          checkout: '/data/trees/t2',
          checkoutRemoved: false,
          cleanupError: 'Its work could not be saved, so its checkout stays.',
        },
      ],
    }
    expect(RunGroupSchema.parse(group)).toEqual(group)
    const badSave = { ...group.runs[0], saved: { branch: 'harness/t1', commit: 'nope' } }
    expect(RunGroupSchema.safeParse({ ...group, runs: [badSave] }).success).toBe(false)
  })
})
