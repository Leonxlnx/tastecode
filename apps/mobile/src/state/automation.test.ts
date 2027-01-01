import { expect, it, onTestFinished, vi } from 'vitest'
import { helpers, hiddenKeys, startRuns, keepRun } from './automation'
import { selectionId, type Selection } from './schedules'
import { groupView, workView, limitsView, historyView } from '../view/automation'
import type { ResultOf, RunGroup, UsageHistoryResult, UsageHistoryTotals } from '@harness/contracts'
import type { ThreadView } from './thread-model'

it('only patches the chosen field and keeps unrelated hidden keys', () => {
  const current = { otherProviders: true, accounts: 'spread', continueAfterRestart: false } as const
  expect(helpers(current, 'otherProviders', false)).toEqual({ ...current, otherProviders: false })
  expect(helpers(current, 'accounts', false)).toEqual({ ...current, accounts: 'same' })
  expect(helpers({}, 'continueAfterRestart', true)).toEqual({
    otherProviders: false,
    continueAfterRestart: true,
  })
  expect(() => helpers(current, 'unrelated', true)).toThrow()
  expect(hiddenKeys(['a', 'b'], ['b', 'c'], false)).toEqual(['a', 'b', 'c'])
  expect(hiddenKeys(['a', 'b'], ['b'], true)).toEqual(['a'])
})
it('sends one scoped setup for each run and checks access on every agent', () => {
  const first: Selection = {
    provider: 'api',
    connectionId: 'desktop',
    model: 'a',
    access: ['auto', 'full'],
  }
  const second: Selection = { provider: 'acp', agent: 'runner', model: 'b', access: ['auto'] }
  const options = new Map([first, second].map((c) => [selectionId(c), c]))
  const draft = {
    projectPath: 'folder',
    threadId: 'chat',
    approval: 'auto',
    prompt: ' Check it ',
    runs: [...options.keys()].map((choice) => ({ choice })),
  }
  expect(startRuns(draft, options)).toEqual({
    projectPath: 'folder',
    sourceThreadId: 'chat',
    approval: 'auto',
    prompt: 'Check it',
    runs: [
      { provider: 'api', connectionId: 'desktop', model: 'a' },
      { provider: 'acp', agent: 'runner', model: 'b' },
    ],
  })
  expect(() => startRuns({ ...draft, approval: 'full', confirmFullAccess: true }, options)).toThrow(
    /access/,
  )
  expect(() => startRuns({ ...draft, runs: Array(9).fill(draft.runs[0]) }, options)).toThrow(/8/)
})
it('keeps only a finished change and pins the destination the user saw', () => {
  const group: RunGroup = {
    id: 'g',
    projectPath: 'p',
    prompt: 'fix',
    createdAt: 1,
    target: { folder: 'p', branch: 'new' },
    startTarget: { folder: 'p', branch: 'old' },
    runs: [
      {
        threadId: 't',
        provider: 'codex',
        position: 0,
        checkoutRemoved: false,
        checkout: 'checkout',
        state: 'done',
        result: { changedFileCount: 1, changedFiles: ['a'], commits: 0, uncommitted: true },
      },
    ],
  }
  const v = groupView(group, () => 'Pine')
  expect(v.runs[0]?.title).toBe('1. Pine · done')
  expect(v.runs[0]?.detail).toContain('1 file, 0 commits')
  expect(v.warning).toMatch(/new.*old.*other runs stop.*ignores/)
  expect(v.runs[0]?.canKeep).toBe(true)
  const empty = groupView({
    ...group,
    runs: [
      {
        ...group.runs[0]!,
        result: { changedFiles: [], changedFileCount: 0, commits: 0, uncommitted: false },
      },
    ],
  })
  expect(empty.runs[0]?.canKeep).toBe(false)
  expect(empty.runs[0]?.detail).toContain('No changes to keep.')
  expect(groupView({ ...group, keeping: true }).runs[0]?.canKeep).toBe(false)
  expect(groupView({ ...group, keptThreadId: 't' }).runs[0]?.canRemove).toBe(false)
  expect(keepRun({ threadId: 't', groupId: 'g', ...v.target })).toEqual({
    threadId: 't',
    groupId: 'g',
    into: group.target,
  })
  expect(() => keepRun({ threadId: 't', groupId: 'g' })).toThrow()
})
it('shows only check reports, with warnings for files the checker changed', () => {
  const view = {
    turnEnded: { t: 42 },
    turnStatus: { t: 'completed', older: 'completed' },
    turnStarted: {},
    items: [
      { role: 'user', turnId: 't', text: 'Question' },
      {
        id: 'r',
        turnId: 't',
        subagent: { check: true, state: 'completed', summary: 'Result', changedFiles: ['path'] },
      },
      { id: 'other', subagent: { state: 'completed' } },
    ],
  } as unknown as ThreadView
  const work = workView(view, [], {
    command: 'test',
    round: 0,
    rounds: 2,
    phase: 'paused',
    since: 0,
  })
  expect(work.turns.at(-1)).toMatchObject({ id: 'older', detail: 'Finished' })
  expect(work.checks).toHaveLength(1)
  expect(work.checks[0]?.detail).toMatch(/Question\nResult\n.*path/)
  expect(work.until?.detail).toMatch(/2 rounds.*next message/)
})
it('distinguishes missing limits, stale values and real reset dates', () => {
  // The year is said only when it is another one than now.
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 20), toFake: ['Date'] })
  onTestFinished(() => void vi.useRealTimers())
  const show = ({ limits, limitSource }: Partial<ResultOf<'usage.summary'>>) =>
    limitsView({ limits: limits ?? [], source: limitSource })
  expect(show({ limits: [] }).windows).toHaveLength(0)
  expect(
    show({
      limits: [],
      limitSource: { provider: 'codex', status: 'unavailable', reason: 'failed', error: 'Offline' },
    }),
  ).toMatchObject({ windows: [], note: 'Offline' })
  expect(
    show({
      limits: [{ label: 'Weekly', usedPercent: 99.6, resetsAt: Date.UTC(2027, 4, 1) }],
      limitSource: { status: 'ready', provider: 'codex', limits: [], stale: true },
    }),
  ).toMatchObject({
    note: expect.stringMatching(/Last known/),
    windows: [
      expect.objectContaining({
        value: '99%',
        sentence: expect.stringMatching(/Weekly. 99 percent used. Resets .*2027/),
      }),
    ],
  })
})
it('groups long histories by week and leaves unpriced usage unpriced', () => {
  const totals = {
    processedTokens: 2,
    unpricedTokens: 2,
    cachedInputTokens: 1,
    uncachedInputTokens: 1,
    outputTokens: 0,
    reasoningTokens: 0,
  } as UsageHistoryTotals
  const history = {
    providers: [{ provider: 'codex', totals, sessionCount: 1 }],
    sources: [
      { provider: 'acp', available: false },
      { provider: 'cursor', available: false },
    ],
    models: [],
    warnings: [],
    totals,
    sessionCount: 1,
    activeDays: 93,
    scan: { status: 'idle' },
    daily: Array.from({ length: 93 }, (_, i) => ({
      date: String(i),
      totals,
      providers: [{ provider: 'codex', tokens: 2 }],
    })),
  } as unknown as UsageHistoryResult
  const result = historyView(history, [])
  expect(result.charts[0]?.slots[0]).toEqual({ tokens: 14, sentence: '0 to 6. 14 tokens.' })
  expect(result).toMatchObject({ tokens: '2', chats: '1', status: '' })
  const scanning = historyView(
    {
      ...history,
      scan: { ...history.scan, status: 'scanning', filesTotal: 0, filesProcessed: 0 },
    },
    [],
  )
  expect(scanning.status).toBe('Looking for usage history…')
  const partial = historyView({ ...history, warnings: ['Scan incomplete'] }, [])
  expect(partial.status).toContain('Scan incomplete')
  expect(result.summary).toContain('No history from ACP, Cursor.')
  expect(result.providers[0]?.title).toBe('Codex')
  expect(result.charts[0]?.title).toBe('Codex')
  expect(result.days).toHaveLength(14)
  expect(result.days.at(-1)?.detail).toContain('14 tokens. Cost unavailable.')
  expect(totals.processedTokens).toBe(2)
})
