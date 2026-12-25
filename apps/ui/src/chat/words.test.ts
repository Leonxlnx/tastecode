import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { atWork, awaited, nowWord } from './words'

const user: ChatItem = { id: 'u', kind: 'user', at: 0, parts: [{ text: 'hi' }] }

describe('atWork', () => {
  it('counts an open thinking block as work, so a long think never reads as quiet', () => {
    const thinking = [user, { id: 't', kind: 'thinking', live: true } as ChatItem]
    expect(atWork(thinking, '')).toBe(true)
    expect(nowWord(thinking)).toBe('Thinking')
  })

  it('counts a running step as work (a command, a tool input still being written)', () => {
    expect(atWork([user], 'Running a command')).toBe(true)
  })

  it('leaves the quiet sign to a turn with nothing open', () => {
    expect(atWork([user], '')).toBe(false)
    expect(atWork([user, { id: 't', kind: 'thinking', ms: 900 } as ChatItem], undefined)).toBe(
      false,
    )
    expect(atWork([user, { id: 'w', kind: 'text', text: 'a', live: true } as ChatItem], '')).toBe(
      false,
    )
  })
})

describe('the word of the working line', () => {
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
