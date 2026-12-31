import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { awaited, namedSince, nowWord, stepsSaid } from './words'

const user: ChatItem = { id: 'u', kind: 'user', at: 0, parts: [{ text: 'hi' }] }

describe('how much has been done', () => {
  it('is read at a glance, also in the thousands', () => {
    expect([0, 1, 12, 8130].map(stepsSaid)).toEqual([
      '0 steps',
      '1 step',
      '12 steps',
      '8,130 steps',
    ])
  })
})

describe('the word of the working line', () => {
  it('says Writing also while a message waits under the answer', () => {
    const text = { id: 'x', kind: 'text', text: 'The store', live: true } as ChatItem
    const waits = { ...user, id: 'q', queued: true } as ChatItem
    expect(nowWord([user, text, waits, { ...waits, id: 'q2' }])).toBe('Writing')
    expect(nowWord([user, text, user])).toBe('Thinking')
  })

  it('does not say Thinking over a row that says it', () => {
    const open = [user, { id: 't', kind: 'thinking', live: true, text: 'The store' } as ChatItem]
    expect(nowWord(open, true)).toBe('Working')
    // Nor back to it for the moment between the thought's end and what follows.
    const done = [user, { id: 't', kind: 'thinking', ms: 900, text: 'The store' } as ChatItem]
    expect(nowWord(done, true)).toBe('Working')
    // Thoughts are hidden, or this one has no words: no row says it.
    expect(nowWord(open, false)).toBe('Thinking')
    expect(nowWord([user, { id: 't', kind: 'thinking', live: true } as ChatItem], true)).toBe(
      'Thinking',
    )
  })
})

describe('namedSince', () => {
  it('is when the step began that the line names, and nothing where it says something else', () => {
    const run = (id: string, detail: string, at: number) =>
      ({
        id,
        kind: 'tool',
        tool: 'run',
        name: 'shell',
        title: 'Run',
        detail,
        state: 'running',
        at,
      }) as ChatItem
    const items = [run('a', 'pnpm test', 10), run('b', 'pnpm lint', 20)]
    expect(namedSince(items, 'Running pnpm test')).toBe(10)
    expect(namedSince(items, 'Running pnpm lint')).toBe(20)
    expect(namedSince(items, 'Asking the service again')).toBeUndefined()
    expect(namedSince(items, '')).toBeUndefined()
  })
})

describe('awaited', () => {
  const run = (id: string, state = 'running') =>
    ({ id, kind: 'tool', tool: 'run', name: 'shell', title: 'Run', state }) as ChatItem
  const text = { id: 'x', kind: 'text', text: 'Now the tests.' } as ChatItem
  const user = { id: 'u', kind: 'user', at: 0, parts: [] } as ChatItem

  it('is what runs since the agent last wrote, whatever stands under it', () => {
    const [server, tests, lint] = [run('server'), run('tests'), run('lint')]
    expect(awaited([server, text, tests, run('done', 'done'), lint, user])).toEqual([lint, tests])
    expect(awaited([server, text])).toEqual([])
  })
})
