import { describe, expect, it } from 'vitest'
import type { HostMessage } from '@yolren/contracts'
import { createReview, GONE } from './review'

const hunk = (id: string, header: string, decision?: 'accept' | 'reject') => ({
  id,
  header,
  oldStart: 1,
  oldLines: 1,
  newStart: 1,
  newLines: 1,
  lines: [],
  ...(decision ? { decision } : {}),
})
const diffOf = (
  version: string,
  hunks = [hunk('h1', '@@ -1 +1 @@'), hunk('h2', '@@ -9 +9 @@')],
) => ({
  threadId: 'th-1',
  version,
  files: [{ path: 'src/a.ts', status: 'modified' as const, binary: false, hunks }],
})

function setup(answers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const asked: { method: string; params: Record<string, unknown> }[] = []
  const told: HostMessage[] = []
  const review = createReview({
    request: (async (method: string, params: Record<string, unknown>) => {
      asked.push({ method, params })
      const answer = answers[method]
      if (!answer) throw new Error(`unexpected ${method}`)
      return answer(params)
    }) as never,
    emit: (message) => void told.push(message),
    threadOf: (ui) => (ui === 'c1' ? 'th-1' : undefined),
    why: (error) => (error instanceof Error ? error.message : 'No reason'),
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  return { review, asked, told, settle }
}

describe('what you have looked at', () => {
  it('is asked and noted for the chat behind the window’s id', async () => {
    const files = [{ path: 'src/a.ts', id: 'x1', state: 'again' as const, since: true }]
    const { review, asked, told, settle } = setup({
      'thread.seenChanges': () => ({ files }),
      'thread.markChanges': () => ({ files: [{ ...files[0], state: 'seen' }], undo: 'u1' }),
      'thread.changesSince': () => ({ patch: '@@ -1 +1 @@\n-a\n+b\n' }),
    })
    review.handle({ type: 'chat.seen', id: 's1', chat: 'c1', paths: ['src/a.ts'] })
    review.handle({
      type: 'chat.markSeen',
      id: 's2',
      chat: 'c1',
      seen: [{ path: 'src/a.ts', id: 'x1' }],
      unseen: [],
    })
    review.handle({ type: 'chat.since', id: 's3', chat: 'c1', path: 'src/a.ts' })
    await settle()
    expect(asked.map((one) => one.params['threadId'])).toEqual(['th-1', 'th-1', 'th-1'])
    expect(told).toMatchObject([
      { type: 'chat.seenFiles', id: 's1', files: [{ state: 'again', since: true }] },
      { type: 'chat.seenFiles', id: 's2', files: [{ state: 'seen' }], undo: 'u1' },
      { type: 'chat.sincePatch', id: 's3', patch: '@@ -1 +1 @@\n-a\n+b\n' },
    ])
    // Taking that mark back names it.
    const back = { seen: [], unseen: ['src/a.ts'], undo: 'u1' }
    review.handle({ type: 'chat.markSeen', id: 's4', chat: 'c1', ...back })
    expect(asked.at(-1)?.params).toEqual({ threadId: 'th-1', ...back })
  })

  it('is answered without files when it cannot be told, so nothing waits for it', async () => {
    const { review, told, settle } = setup({})
    review.handle({ type: 'chat.seen', id: 's1', chat: 'c1', paths: [] })
    review.handle({ type: 'chat.seen', id: 's2', chat: 'unknown', paths: [] })
    review.handle({ type: 'chat.since', id: 's3', chat: 'c1', path: 'a' })
    await settle()
    expect(told).toEqual([
      { type: 'chat.seenFiles', id: 's2' },
      { type: 'chat.seenFiles', id: 's1' },
      { type: 'chat.sincePatch', id: 's3', patch: null },
    ])
  })
})

describe('keeping or undoing a hunk, through the server', () => {
  it('reads the chat’s changes without their lines', async () => {
    const { review, told, settle } = setup({ 'thread.diff': () => diffOf('v1') })
    review.handle({ type: 'chat.diff', id: 'd1', chat: 'c1' })
    await settle()
    expect(told).toEqual([
      {
        type: 'chat.review',
        id: 'd1',
        files: [
          {
            path: 'src/a.ts',
            status: 'modified',
            binary: false,
            hunks: [
              { id: 'h1', header: '@@ -1 +1 @@' },
              { id: 'h2', header: '@@ -9 +9 @@' },
            ],
          },
        ],
      },
    ])
  })

  it('undoes a hunk on a fresh read and hands back what puts it back', async () => {
    const { review, asked, told, settle } = setup({
      'thread.diff': () => diffOf('v2'),
      'thread.reviewHunk': () => ({ diff: diffOf('v3', [hunk('h1', '@@ -1 +1 @@')]), undo: 'u-1' }),
    })
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r1',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    await settle()
    expect(asked.map((one) => one.method)).toEqual(['thread.diff', 'thread.reviewHunk'])
    expect(asked[1]!.params).toEqual({
      threadId: 'th-1',
      version: 'v2',
      path: 'src/a.ts',
      hunkId: 'h2',
      decision: 'reject',
    })
    expect(told).toMatchObject([{ type: 'chat.reviewed', id: 'r1', ok: true, undo: 'u-1' }])
  })

  it('says a hunk is gone instead of undoing something else', async () => {
    const { review, asked, told, settle } = setup({
      'thread.diff': () => diffOf('v2', [hunk('h1', '@@ -1 +1 @@')]),
    })
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r1',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    await settle()
    expect(asked.map((one) => one.method)).toEqual(['thread.diff'])
    expect(told).toMatchObject([{ type: 'chat.reviewed', ok: false, error: GONE }])
  })

  it('reads once more when the folder moved between reading and acting', async () => {
    let reads = 0
    let tries = 0
    const { review, told, settle } = setup({
      'thread.diff': () => diffOf(`v${++reads}`),
      'thread.reviewFile': () => {
        if (++tries === 1) throw new Error('Refresh the diff and try again.')
        return { diff: diffOf('v9', []) }
      },
    })
    review.handle({
      type: 'chat.reviewFile',
      id: 'f1',
      chat: 'c1',
      path: 'src/a.ts',
      decision: 'accept',
    })
    await settle()
    await settle()
    expect(tries).toBe(2)
    expect(told).toMatchObject([{ type: 'chat.reviewed', id: 'f1', ok: true }])
  })

  it('acts on the last read without reading the folder again (one read per undo)', async () => {
    const { review, asked, told, settle } = setup({
      'thread.diff': () => diffOf('v1'),
      'thread.reviewHunk': () => ({ diff: diffOf('v2', [hunk('h1', '@@ -1 +1 @@')]), undo: 'u-1' }),
      'thread.undoReview': () => ({ diff: diffOf('v3') }),
    })
    review.handle({ type: 'chat.diff', id: 'd1', chat: 'c1' })
    await settle()
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r1',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    await settle()
    // The next action goes on the read the first one answered with (v2), the put back's on v3.
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r2',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h1',
      decision: 'accept',
    })
    await settle()
    review.handle({ type: 'chat.undoReview', id: 'p1', chat: 'c1', undo: 'u-1' })
    await settle()
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r3',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    await settle()

    expect(asked.map((one) => one.method)).toEqual([
      'thread.diff',
      'thread.reviewHunk',
      'thread.reviewHunk',
      'thread.undoReview',
      'thread.reviewHunk',
    ])
    expect(
      asked.filter((one) => one.method === 'thread.reviewHunk').map((one) => one.params.version),
    ).toEqual(['v1', 'v2', 'v3'])
    expect(told.filter((one) => one.type === 'chat.reviewed')).toMatchObject([
      { id: 'r1', ok: true },
      { id: 'r2', ok: true },
      { id: 'p1', ok: true },
      { id: 'r3', ok: true },
    ])
  })

  it('reads afresh when the folder moved since the last read, then acts', async () => {
    let reads = 0
    const { review, asked, told, settle } = setup({
      'thread.diff': () => diffOf(`v${++reads}`),
      'thread.reviewHunk': (params) => {
        if (params.version !== 'v2') throw new Error('Refresh the diff and try again.')
        return { diff: diffOf('v3', [hunk('h1', '@@ -1 +1 @@')]) }
      },
    })
    review.handle({ type: 'chat.diff', id: 'd1', chat: 'c1' })
    await settle()
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r1',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    for (let i = 0; i < 4; i++) await settle()

    expect(asked.map((one) => one.method)).toEqual([
      'thread.diff',
      'thread.reviewHunk',
      'thread.diff',
      'thread.reviewHunk',
    ])
    expect(told.at(-1)).toMatchObject({ type: 'chat.reviewed', id: 'r1', ok: true })
  })

  it('reads afresh for a hunk the last read did not have, before calling it gone', async () => {
    let reads = 0
    const { review, asked, told, settle } = setup({
      // The first read lacks h2; the folder has it by the time of the action.
      'thread.diff': () =>
        ++reads === 1 ? diffOf('v1', [hunk('h1', '@@ -1 +1 @@')]) : diffOf('v2'),
      'thread.reviewHunk': () => ({ diff: diffOf('v3', [hunk('h1', '@@ -1 +1 @@')]) }),
    })
    review.handle({ type: 'chat.diff', id: 'd1', chat: 'c1' })
    await settle()
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r1',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    for (let i = 0; i < 4; i++) await settle()

    expect(asked.map((one) => one.method)).toEqual([
      'thread.diff',
      'thread.diff',
      'thread.reviewHunk',
    ])
    expect(asked[2]!.params.version).toBe('v2')
    expect(told.at(-1)).toMatchObject({ type: 'chat.reviewed', id: 'r1', ok: true })
  })

  it('passes the server’s refusal of a put back on, with nothing else done', async () => {
    const { review, told, settle } = setup({
      'thread.undoReview': () => {
        throw new Error('These lines changed since the undo, so it can’t be put back.')
      },
    })
    review.handle({ type: 'chat.undoReview', id: 'p1', chat: 'c1', undo: 'u-1' })
    await settle()
    expect(told).toEqual([
      {
        type: 'chat.reviewed',
        id: 'p1',
        ok: false,
        error: 'These lines changed since the undo, so it can’t be put back.',
      },
    ])
  })

  it('answers at once for a chat the server doesn’t know yet', async () => {
    const { review, asked, told, settle } = setup({})
    review.handle({ type: 'chat.diff', id: 'd1', chat: 'unknown' })
    await settle()
    expect(asked).toEqual([])
    expect(told).toMatchObject([{ type: 'chat.review', id: 'd1', error: 'No reason' }])
  })

  it('leaves out lines past the total cap: Changes reads those files itself', async () => {
    const { changedPatches } = await import('./review')
    const line = { kind: 'addition' as const, text: 'x'.repeat(200 * 1024) }
    const file = (path: string) => ({
      path,
      status: 'modified' as const,
      binary: false,
      hunks: [{ ...hunk(`${path}-new`, '@@ -1 +1 @@'), lines: [line] }],
    })
    const paths = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((one) => `src/${one}.ts`)
    const before = { version: 'v1', files: paths.map((path) => ({ path, hunks: [{ id: 'old' }] })) }
    const patches = changedPatches(before, { files: paths.map(file) as never })!
    const sent = Object.values(patches).reduce((sum, one) => sum + one.length, 0)
    expect(Object.keys(patches).length).toBe(5)
    expect(sent).toBeLessThanOrEqual(1024 * 1024)
  })

  it('brings the lines of the file an undo changed, and none for a keep', async () => {
    const line = (kind: 'context' | 'addition' | 'deletion', text: string) => ({ kind, text })
    const after = {
      ...hunk('h1', '@@ -1,2 +1,2 @@'),
      lines: [line('deletion', 'old'), line('addition', 'new'), line('context', 'same')],
    }
    const { review, told, settle } = setup({
      'thread.diff': () => diffOf('v1'),
      'thread.reviewHunk': (params) =>
        params.decision === 'reject'
          ? { diff: diffOf('v2', [after as never]), undo: 'u-1' }
          : { diff: diffOf('v2', [after as never]) },
    })
    review.handle({ type: 'chat.diff', id: 'd1', chat: 'c1' })
    await settle()
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r1',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h2',
      decision: 'reject',
    })
    await settle()
    expect(told.at(-1)).toMatchObject({
      ok: true,
      patches: { 'src/a.ts': '@@ -1,2 +1,2 @@\n-old\n+new\n same\n' },
    })
    review.handle({
      type: 'chat.reviewHunk',
      id: 'r2',
      chat: 'c1',
      path: 'src/a.ts',
      hunk: 'h1',
      decision: 'accept',
    })
    await settle()
    expect(told.at(-1)).toMatchObject({ ok: true })
    expect(told.at(-1)).not.toHaveProperty('patches')
  })
})
