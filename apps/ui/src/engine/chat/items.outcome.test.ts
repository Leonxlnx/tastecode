import { describe, expect, it } from 'vitest'
import type { Item } from '../core/dev'
import { toolRow } from './items'

const row = (item: Partial<Item> & Pick<Item, 'type'>) =>
  toolRow('s', { id: 's', turnId: 't', status: 'completed', createdAt: 4000, ...item }, 'E:/app')

const TESTS = `> app@1.0.0 test
> vitest run

 RUN  v4.1.10

 ✓ src/a.test.ts (12 tests)
 FAIL  src/peek.test.ts > keeps its width
AssertionError: expected 280 to be 296

 Test Files  1 failed | 1 passed (2)
------------`

describe('how a step went, on its row', () => {
  it('says since when it runs, then how long it took', () => {
    const running = row({ type: 'command', status: 'started', command: 'pnpm test' })
    expect(running).toMatchObject({ state: 'running', at: 4000 })
    expect(running.ms).toBeUndefined()
    const done = row({ type: 'command', command: 'pnpm test', durationMs: 241_000.4 })
    expect(done).toMatchObject({ state: 'done', ms: 241_000 })
    expect(done.at).toBeUndefined()
    expect(row({ type: 'tool_call', text: 'Read\n{"file_path":"a.ts"}' }).ms).toBeUndefined()
  })

  it('says the exit code of a command that failed, and the first line that says why', () => {
    const failed = row({ type: 'command', command: 'pnpm test', exitCode: 1, text: TESTS })
    expect(failed).toMatchObject({
      state: 'failed',
      exit: 1,
      why: 'FAIL  src/peek.test.ts > keeps its width',
    })
    // An agent that says the code in the output's first line: once is enough.
    const said = row({
      type: 'command',
      status: 'failed',
      command: 'nope',
      exitCode: 127,
      text: 'Exit code 127\n/usr/bin/bash: line 1: nope: command not found',
    })
    expect(said).toMatchObject({
      exit: 127,
      why: '/usr/bin/bash: line 1: nope: command not found',
      output: '/usr/bin/bash: line 1: nope: command not found',
    })
    // Nothing it printed reads like a reason: its last words.
    const odd = 'Checking 3 files\n0 errors in a.ts\nb.ts has 2 long lines\n}'
    expect(row({ type: 'command', exitCode: 2, text: odd }).why).toBe('b.ts has 2 long lines')
    const silent = row({ type: 'command', exitCode: 1, command: 'grep x a.ts' })
    expect(silent).toMatchObject({ exit: 1 })
    expect(silent.why).toBeUndefined()
    // Nor does it repeat the row's own Failed.
    expect(row({ type: 'command', exitCode: 1, text: 'FAIL' }).why).toBeUndefined()
  })

  it.each([
    [
      'tests that passed',
      'PASS a\n✓ handles error responses\n✓ throws on failure\nFAIL b.test.ts\nexpected 1 to be 2',
      'FAIL b.test.ts',
    ],
    [
      'the name of a file',
      'src/error-boundary.tsx ok\nCompiled error-handler.ts\nTS2322: type mismatch in x.ts\nDone',
      'TS2322: type mismatch in x.ts',
    ],
    [
      'the title over some tests',
      'PASS a\n  error handling\n    √ says no\nb\n  × adds up\n    Error: 3 is not 4',
      '× adds up',
    ],
    [
      'a test by its name in code',
      '=== RUN   TestError\n--- PASS: TestError (0.00s)\n=== RUN   TestAdd\n--- FAIL: TestAdd (0.00s)',
      '--- FAIL: TestAdd (0.00s)',
    ],
    [
      'a passed test of a verbose run',
      'tests/test_error.py::test_fails PASSED [ 50%]\ntests/test_a.py::test_add FAILED [100%]\nE   assert 1 == 2',
      'tests/test_a.py::test_add FAILED [100%]',
    ],
    [
      'a count of none',
      'ℹ fail 0\nFailed: 0, Passed: 5\n2 warnings, 0 errors\nsrc/a.ts(3,5): error TS2322: No.',
      'src/a.ts(3,5): error TS2322: No.',
    ],
    [
      'a program that passes on the exit of another',
      'sh: vite: command not found\nerror: script "dev" exited with code 127',
      'sh: vite: command not found',
    ],
    ['an option', 'eslint --fail-on-error src\nsrc is empty', 'src is empty'],
    [
      'a mark that stands alone',
      '--- FAIL\nassertion failed: 3 is not 4\nFAIL',
      'assertion failed: 3 is not 4',
    ],
  ])('does not take %s for the reason', (_, text, why) => {
    expect(row({ type: 'command', exitCode: 1, text }).why).toBe(why)
  })

  it('keeps the reasons programs give in other ways', () => {
    for (const why of [
      'error[E0425]: cannot find value `x` in this scope',
      'fatal: not a git repository (or any of the parent directories): .git',
      'npm error Missing script: "tset"',
      'java.lang.IllegalStateException: Could not start',
      'Tests: 1 failed, 3 passed, 4 total',
      'error: 0 files matched',
      "'tset' is not recognized as an internal or external command,",
      'node:fs: EACCES, permission denied',
      'not ok 2 - adds up',
      'Lint failed: a.ts is not ok',
      'ERROR: build failed',
    ])
      expect(row({ type: 'command', exitCode: 1, text: `Working\n${why}\nBye` }).why).toBe(why)
    // Everything it says went well: the exit code stands alone.
    expect(row({ type: 'command', exitCode: 1, text: '✓ handles errors\nPASS a' }).why).toBe(
      undefined,
    )
  })

  it('says why a call or an edit failed', () => {
    const fetched = row({
      type: 'tool_call',
      status: 'failed',
      text: 'WebFetch\n{"url":"https://example.com"}\nRequest failed with status 503\nretry later',
    })
    expect(fetched.why).toBe('Request failed with status 503')
    expect(fetched.exit).toBeUndefined()
    const diff = '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new'
    const edit = {
      type: 'file_change' as const,
      status: 'failed' as const,
      path: 'E:/app/a.ts',
      text: `${diff}\n\n<tool_use_error>File has not been read yet. Read it first.</tool_use_error>`,
    }
    expect(row(edit).why).toBe('File has not been read yet. Read it first.')
    expect(row({ ...edit, text: diff }).why).toBeUndefined()
  })
})
