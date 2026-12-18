import { describe, expect, it, vi } from 'vitest'
import { commandsFor, ownCommand } from '../../chat/commands'
import { groupLines, runLine } from './parallel'

// The words only; the window's bridge is not there in Node.
vi.mock('../../host', () => ({ host: { engine: false }, request: () => new Promise(() => {}) }))

describe('/parallel', () => {
  it('exists only while the server has parallel runs on', () => {
    const names = (parallel?: boolean) =>
      commandsFor([], false, parallel === undefined ? {} : { parallel }).map((one) => one.name)
    expect(names()).not.toContain('parallel')
    expect(names(false)).not.toContain('parallel')
    expect(names(true)).toContain('parallel')
    expect(ownCommand('/parallel 3 Fix the cart', false)).toBeNull()
    expect(ownCommand('/parallel 3 Fix the cart', false, { parallel: true })).toEqual({
      name: 'parallel',
      rest: '3 Fix the cart',
    })
  })

  it('says each run in one line: state, branch, what it changed', () => {
    expect(
      runLine({
        number: 1,
        chat: 'th-1',
        provider: 'codex',
        state: 'needs_you',
        branch: 'harness/th-1',
        checkoutRemoved: false,
        result: { commits: 1, files: ['a.ts', 'b.ts'], fileCount: 2, uncommitted: true },
      }),
    ).toBe('1. needs you · harness/th-1 · 1 commit · 2 files · uncommitted work')
    expect(
      runLine({
        number: 2,
        provider: 'grok',
        state: 'failed',
        error: 'Grok is not installed.',
        checkoutRemoved: false,
      }),
    ).toBe('2. failed · Grok is not installed.')
    expect(
      groupLines({
        id: 'g',
        cwd: 'E:/work/shop',
        prompt: 'Keep the cart.',
        created: 1,
        runs: [
          {
            number: 1,
            provider: 'codex',
            state: 'done',
            branch: 'harness/a',
            checkoutRemoved: true,
            result: { commits: 0, files: [], fileCount: 0, uncommitted: false },
          },
        ],
      }),
    ).toBe(
      '1 runs of “Keep the cart.” from this folder:\n1. done · harness/a · 0 commits · 0 files · checkout removed',
    )
  })
})
