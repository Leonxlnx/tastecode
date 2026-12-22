import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { Streamer } from './events.js'
import type { SessionUpdate, ToolCallContent } from './protocol.js'

type Edit = { path: string; oldText?: string | null; newText: string }

const contentOf = (edits: Edit[]): ToolCallContent[] =>
  edits.map((edit) => ({ type: 'diff' as const, ...edit }))

const edited = (
  edits: Edit[],
  status: 'pending' | 'completed' | 'failed' = 'completed',
): SessionUpdate => ({
  sessionUpdate: status === 'pending' ? 'tool_call' : 'tool_call_update',
  toolCallId: 'e1',
  title: 'Edit a.ts',
  kind: 'edit',
  status,
  content: contentOf(edits),
})

const finished = (status: 'completed' | 'failed'): SessionUpdate => ({
  sessionUpdate: 'tool_call_update',
  toolCallId: 'e1',
  status,
})

const completed = (events: DomainEvent[]): Item[] =>
  events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))

const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}\n`).join('')

describe('what an ACP edit says it changed', () => {
  it('counts one changed line in a long file as one line', () => {
    // Several agents name the whole file before and after for an edit of a single line.
    const [item] = completed(
      new Streamer('turn').translate(
        edited([
          {
            path: '/repo/a.ts',
            oldText: lines(1, 800),
            newText: `${lines(1, 399)}changed\n${lines(401, 800)}`,
          },
        ]),
      ),
    )
    expect(item).toMatchObject({ path: '/repo/a.ts', linesAdded: 1, linesRemoved: 1 })
    expect(item?.text).toBe(
      [
        'diff --git a//repo/a.ts b//repo/a.ts',
        '--- a//repo/a.ts',
        '+++ b//repo/a.ts',
        '@@ -397,7 +397,7 @@',
        ' line 397',
        ' line 398',
        ' line 399',
        '-line 400',
        '+changed',
        ' line 401',
        ' line 402',
        ' line 403',
      ].join('\n'),
    )
  })

  it('leaves the diff of the whole turn to the server', () => {
    const streamer = new Streamer('turn')
    // Grok and Kimi name the replaced passage, not the file. Read as whole files these two
    // made a patch that ends at the passage, and Undo could not reverse it.
    const events = [
      ...streamer.translate(edited([{ path: '/repo/a.ts', oldText: 'b', newText: 'B' }])),
      ...streamer.translate({
        ...edited([{ path: '/repo/a.ts', oldText: 'd', newText: 'D' }]),
        toolCallId: 'e2',
      }),
    ]
    expect(events.some((event) => event.type === 'diff.updated')).toBe(false)
    expect(completed(events)).toMatchObject([
      { id: 'e1', path: '/repo/a.ts', linesAdded: 1, linesRemoved: 1 },
      { id: 'e2', path: '/repo/a.ts', linesAdded: 1, linesRemoved: 1 },
    ])
  })

  it('names every file one call changed', () => {
    const items = completed(
      new Streamer('turn').translate(
        edited([
          { path: '/repo/a.ts', oldText: 'one\n', newText: 'two\n' },
          { path: '/repo/b.ts', oldText: null, newText: 'new\nfile\n' },
          { path: '/repo/a.ts', oldText: 'five\n', newText: '' },
        ]),
      ),
    )
    expect(items).toMatchObject([
      { id: 'e1', type: 'file_change', path: '/repo/a.ts', linesAdded: 1, linesRemoved: 2 },
      { id: 'e1:2', type: 'file_change', path: '/repo/b.ts', linesAdded: 2, linesRemoved: 0 },
    ])
    expect(items[0]?.text?.match(/^@@/gm)).toHaveLength(2)
  })

  it.each([null, ''])('shows a file created from %j as all new', (oldText) => {
    const [item] = completed(
      new Streamer('turn').translate(
        edited([{ path: '/repo/new.ts', oldText, newText: 'one\ntwo\n' }]),
      ),
    )
    expect(item).toMatchObject({ linesAdded: 2, linesRemoved: 0 })
    expect(item?.text).toContain('--- /dev/null\n+++ b//repo/new.ts\n@@ -0,0 +1,2 @@\n+one\n+two')
  })

  it('takes the change from an earlier frame when the completion does not repeat it', () => {
    const streamer = new Streamer('turn')
    const edit = { path: '/repo/a.ts', oldText: 'old\n', newText: 'new\n' }
    expect(completed(streamer.translate(edited([edit], 'pending')))).toEqual([])
    expect(completed(streamer.translate(finished('completed')))).toMatchObject([
      { path: '/repo/a.ts', linesAdded: 1, linesRemoved: 1 },
    ])
  })

  it('takes the change from the permission request when only that one names it', () => {
    const streamer = new Streamer('turn')
    const edit = { path: '/repo/a.ts', oldText: 'old\n', newText: 'new\n' }
    streamer.note('e1', { kind: 'edit', content: contentOf([edit]) })
    expect(completed(streamer.translate(finished('completed')))).toMatchObject([
      { path: '/repo/a.ts', linesAdded: 1, linesRemoved: 1 },
    ])
  })

  it('counts nothing for an edit that was refused', () => {
    const streamer = new Streamer('turn')
    const edit = { path: '/repo/a.ts', oldText: 'old\n', newText: 'new\n' }
    streamer.note('e1', { kind: 'edit', content: contentOf([edit]) })
    const [item] = completed(streamer.translate(finished('failed')))
    expect(item).toMatchObject({ type: 'file_change', status: 'failed', path: '/repo/a.ts' })
    expect(item?.linesAdded).toBeUndefined()
    expect(item?.text).toBeUndefined()
  })
})
