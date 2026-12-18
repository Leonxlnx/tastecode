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
})
