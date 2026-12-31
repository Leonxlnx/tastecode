import type { ChatSetup, ChatSummary } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import type { Kept } from '../core/types'
import { keptFailedStarts, sanitizeWhere, type FailedStart } from './failed-starts'

function memoryKept(): Kept & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

const summary = (id: string, over: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  title: 'Ship worktree',
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 100,
  updated: 200,
  state: 'running',
  unread: false,
  ...over,
})

const setup: ChatSetup = { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'ask' }

describe('failed-starts persistence (S034)', () => {
  it('persists and restores where (isolate + base), from, and account across restarts', () => {
    const kept = memoryKept()
    const first = keptFailedStarts(kept)
    first.keep({
      summary: summary('ui-1'),
      setup,
      why: 'Codex is not installed.',
      where: { isolate: true, base: 'release/2.4' },
      from: 'th-old',
      account: 'work',
    })

    // Fresh store on the same persisted storage (app restart).
    const second = keptFailedStarts(kept)
    expect(second.all()).toEqual([
      {
        summary: { ...summary('ui-1'), state: 'failed' },
        setup,
        why: 'Codex is not installed.',
        where: { isolate: true, base: 'release/2.4' },
        from: 'th-old',
        account: 'work',
      },
    ])
  })

  it('preserves where, from, and account when retitling a failed start', () => {
    const kept = memoryKept()
    const store = keptFailedStarts(kept)
    store.keep({
      summary: summary('ui-1'),
      setup,
      why: 'No agent.',
      where: { isolate: true, base: 'main' },
      from: 'th-0',
      account: 'team',
    })
    store.retitle('ui-1', 'Renamed failed chat')

    expect(keptFailedStarts(kept).all()).toEqual([
      {
        summary: { ...summary('ui-1', { title: 'Renamed failed chat' }), state: 'failed' },
        setup,
        why: 'No agent.',
        where: { isolate: true, base: 'main' },
        from: 'th-0',
        account: 'team',
        // The name it was given, which no first words take the place of when it is sent again.
        named: true,
      },
    ])
  })

  it('remains backwards-compatible with legacy records lacking where/from/account', () => {
    const kept = memoryKept()
    kept.setItem(
      'tastecode.ui.failedStarts',
      JSON.stringify([{ summary: summary('ui-legacy'), setup, why: 'Offline' }]),
    )
    const [one] = keptFailedStarts(kept).all()
    expect(one).toEqual({
      summary: { ...summary('ui-legacy'), state: 'failed' },
      setup,
      why: 'Offline',
    })
    expect(one).not.toHaveProperty('where')
    expect(one).not.toHaveProperty('from')
    expect(one).not.toHaveProperty('account')
  })

  it('sanitizes malformed optional fields without dropping valid failed starts', () => {
    const kept = memoryKept()
    kept.setItem(
      'tastecode.ui.failedStarts',
      JSON.stringify([
        {
          summary: summary('ui-bad-opt'),
          setup,
          why: 'Failed',
          where: { isolate: 'yes', base: '   ' },
          from: '',
          account: 42,
        },
        { bad: true },
      ]),
    )
    expect(keptFailedStarts(kept).all()).toEqual([
      {
        summary: { ...summary('ui-bad-opt'), state: 'failed' },
        setup,
        why: 'Failed',
      },
    ])
    expect(sanitizeWhere({ isolate: true })).toEqual({ isolate: true })
    expect(sanitizeWhere({ isolate: true, base: 'feat/x' })).toEqual({
      isolate: true,
      base: 'feat/x',
    })
    expect(sanitizeWhere({ base: '   ' })).toBeUndefined()
    expect(sanitizeWhere(null)).toBeUndefined()
  })

  it('replaces duplicate chat entries, forgets deleted ones, and handles storage failures', () => {
    const kept = memoryKept()
    const store = keptFailedStarts(kept)
    store.keep({
      summary: summary('ui-1'),
      setup,
      why: 'First failure',
      where: { isolate: true },
    })
    store.keep({
      summary: summary('ui-1'),
      setup,
      why: 'Second failure',
      where: { isolate: true, base: 'dev' },
    })
    expect(store.all()).toHaveLength(1)
    expect(store.all()[0]).toMatchObject({
      why: 'Second failure',
      where: { isolate: true, base: 'dev' },
    })

    store.forget('ui-1')
    expect(store.all()).toEqual([])

    const broken: Kept = {
      getItem: () => '{bad json',
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    const failing = keptFailedStarts(broken)
    expect(failing.all()).toEqual([])
    expect(() =>
      failing.keep({ summary: summary('ui-2'), setup, why: 'No disk' } as FailedStart),
    ).not.toThrow()
  })
})
