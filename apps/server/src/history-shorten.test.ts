import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { shortenDiff, shortenEvent } from './history-shorten.js'
import { limitTurnDiff } from './turn-diff-limit.js'

const step = (item: Partial<Item>): DomainEvent => ({
  type: 'item.completed',
  item: { id: 'step', turnId: 'turn', type: 'command', status: 'completed', createdAt: 0, ...item },
})
const shortened = (item: Partial<Item>): Item => {
  const event = shortenEvent(step(item))
  if (event.type !== 'item.completed') throw new Error('not a step')
  return event.item
}
const lines = (count: number, line: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n')

describe('a step on a history page', () => {
  it('is the same event when nothing in it is long', () => {
    const event = step({ command: 'pnpm test', text: 'x'.repeat(4_000) })
    expect(shortenEvent(event)).toBe(event)
  })

  it('keeps the first and last part of a long output and says how long it was', () => {
    const text = `first\n${'.'.repeat(500_000)}\nlast`
    const item = shortened({ command: 'pnpm test', text })
    expect(item.text!.length).toBeLessThan(4_100)
    expect(item.text!.startsWith('first\n')).toBe(true)
    expect(item.text!.endsWith('\nlast')).toBe(true)
    expect(item.text).toContain('… 496,011 more characters …')
    expect(item.shortened).toEqual({ text: text.length })
    // Shortened once: a second pass has nothing whole to measure.
    const again = step(item)
    expect(shortenEvent(again)).toBe(again)
  })

  it('never cuts a character in half', () => {
    const item = shortened({ text: '😀'.repeat(40_000).slice(1) })
    expect(item.text!.isWellFormed()).toBe(false) // the first half was cut off before
    expect(shortened({ text: `a${'😀'.repeat(40_000)}` }).text!.isWellFormed()).toBe(true)
  })

  it('leaves what was said whole up to a size no page could carry', () => {
    const text = 'word '.repeat(30_000)
    expect(shortened({ type: 'message', role: 'assistant', text }).text).toBe(text)
    const huge = 'word '.repeat(300_000)
    expect(shortened({ type: 'message', role: 'user', text: huge }).shortened).toEqual({
      text: huge.length,
    })
  })

  it('keeps the arguments of a tool call readable', () => {
    const args = { file_path: '/repo/src/long.ts', content: 'line\n'.repeat(20_000) }
    const item = shortened({
      type: 'tool_call',
      text: `Write\n${JSON.stringify(args)}\n${'written '.repeat(20_000)}`,
    })
    expect(item.text!.length).toBeLessThan(4_200)
    const [name, json] = item.text!.split('\n')
    expect(name).toBe('Write')
    const kept = JSON.parse(json!) as typeof args
    expect(kept.file_path).toBe(args.file_path)
    expect(kept.content.length).toBeLessThan(1_500)
  })

  it('sends what a step that still runs was given whole: it may wait to be allowed', () => {
    const running = (item: Partial<Item>) => {
      const event = shortenEvent({
        type: 'item.started',
        item: {
          id: 'step',
          turnId: 'turn',
          type: 'command',
          createdAt: 0,
          ...item,
          status: 'started',
        },
      })
      if (event.type !== 'item.started') throw new Error('not a step')
      return event.item
    }
    const text = `Write\n${JSON.stringify({ file_path: '/repo/a.ts', content: 'line\n'.repeat(9_000) })}`
    expect(running({ type: 'tool_call', text })).toMatchObject({ text })
    expect(running({ type: 'tool_call', text })).not.toHaveProperty('shortened')
    const command = `node -e "${'run();'.repeat(2_000)}"`
    expect(running({ command })).toMatchObject({ command })
    // What it wrote so far is still only the first and last part.
    const wrote = running({ type: 'tool_call', text: `${text}\n${'out '.repeat(50_000)}` })
    expect(wrote.text!.startsWith(text)).toBe(true)
    expect(wrote.text!.length).toBeLessThan(text.length + 4_200)
    expect(running({ command, text: 'out '.repeat(50_000) }).text!.length).toBeLessThan(4_200)
  })

  it('keeps what a check found whole, and cuts what a sub-agent answered', () => {
    const summary = 'A point. '.repeat(2_000)
    const answered = (check?: true): DomainEvent => ({
      type: 'item.completed',
      item: {
        id: 'agent',
        turnId: 't1',
        type: 'tool_call',
        status: 'completed',
        createdAt: 0,
        subagent: { id: 'a1', state: 'completed', summary, ...(check ? { check } : {}) },
      },
    })
    const check = answered(true)
    expect(shortenEvent(check)).toBe(check)
    expect(shortenEvent(answered())).toMatchObject({
      item: { shortened: { summary: summary.length } },
    })
  })

  it('keeps a JSON answer JSON', () => {
    const answer = { content: [{ type: 'text', text: 'row\n'.repeat(50_000) }] }
    const item = shortened({ type: 'tool_call', text: `query\n{"q":1}\n${JSON.stringify(answer)}` })
    expect(item.text!.length).toBeLessThan(4_100)
    const kept = JSON.parse(item.text!.split('\n').slice(2).join('\n')) as typeof answer
    expect(kept.content[0]!.text.startsWith('row\nrow\n')).toBe(true)
  })

  describe('a patch of many files', () => {
    const names = Array.from({ length: 8 }, (_, index) => `src/${index}.ts`)
    const text = names
      .map(
        (name, at) =>
          `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1,30 @@\n-gone\n${lines(30, (n) => `+const line${n} = ${at}${'.'.repeat(20)}`)}\n`,
      )
      .join('')

    it('names each of them, with the counts of those whose lines are left out', () => {
      const item = shortened({ type: 'file_change', text })
      expect([...item.text!.matchAll(/^\+\+\+ b\/(.*)$/gm)].map(([, name]) => name)).toEqual(names)
      expect(item.text!.match(/^Lines left out: \+30 -1$/gm)!.length).toBeGreaterThan(3)
      expect(item.text!.length).toBeLessThan(5_000)
    })

    it('names no more of them than a page can carry', () => {
      const many = lines(5_000, (n) => `--- a/${n}.ts\n+++ b/${n}.ts\n@@ -1 +1 @@\n-a\n+b`)
      expect(shortened({ type: 'file_change', text: many }).text!.length).toBeLessThan(13_000)
    })

    it('is whole while it may wait to be allowed', () => {
      const event: DomainEvent = {
        type: 'item.started',
        item: {
          id: 'step',
          turnId: 'turn',
          type: 'file_change',
          status: 'started',
          createdAt: 0,
          text,
        },
      }
      expect(shortenEvent(event)).toBe(event)
    })
  })
  it("counts a file change's lines before cutting it", () => {
    const text = `--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,5000 @@\n${lines(5_000, (n) => `+line ${n}`)}`
    const item = shortened({ type: 'file_change', path: 'src/new.ts', text })
    expect(item).toMatchObject({ linesAdded: 5_000, linesRemoved: 0 })
    expect(item.text!.length).toBeLessThan(4_200)
    expect(shortened({ type: 'file_change', text, linesAdded: 7 }).linesAdded).toBe(7)
  })
})

describe('a long diff', () => {
  const file = (name: string, count: number) =>
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -10,${count} +10,${count} @@\n${lines(count, (n) => (n % 2 ? `+new ${n}` : `-old ${n}`))}\n`

  it('names every file with its counts', () => {
    const diff = `${file('a.ts', 2_000)}${file('b.ts', 4)}${file('c.ts', 2_000)}`
    const event = shortenEvent({ type: 'diff.updated', turnId: 'turn', diff })
    if (event.type !== 'diff.updated') throw new Error('not a diff')
    expect(event.shortened).toEqual({
      diff: diff.length,
      files: [
        { path: 'a.ts', added: 1_000, removed: 1_000 },
        { path: 'b.ts', added: 2, removed: 2 },
        { path: 'c.ts', added: 1_000, removed: 1_000 },
      ],
    })
    expect(event.diff.length).toBeLessThan(4_300)
  })

  it('names a file whose lines were too many for the chat to keep', () => {
    const whole = `${file('a.ts', 4)}${file('huge.ts', 20_000)}${file('c.ts', 2_000)}`
    const diff = limitTurnDiff(whole, 60_000)
    expect(diff).toContain('Lines left out: +10000 -10000')
    expect(shortenDiff(diff, 3_000, 1_000).files).toEqual([
      { path: 'a.ts', added: 2, removed: 2 },
      { path: 'huge.ts', added: 10_000, removed: 10_000 },
      { path: 'c.ts', added: 1_000, removed: 1_000 },
    ])
  })

  it('stays a diff whose last part has its own header and line numbers', () => {
    const diff = `--- a/a.ts\n+++ b/a.ts\n@@ -1,3000 +1,3000 @@\n${lines(3_000, (n) => ` line ${n + 1}`)}`
    const { text } = shortenDiff(diff, 3_000, 1_000)
    const hunks = [...text.matchAll(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@\n line (\d+)$/gm)]
    expect(hunks).toHaveLength(2)
    for (const [, before, after, line] of hunks) {
      expect(before).toBe(line)
      expect(after).toBe(line)
    }
    expect(text.split('\n').filter((line) => line.startsWith('\\ …'))).toHaveLength(1)
  })

  it('cuts a change that is one long line', () => {
    const { text, files } = shortenDiff(
      `--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-${'a'.repeat(50_000)}\n+${'b'.repeat(50_000)}`,
      3_000,
      1_000,
    )
    expect(files).toEqual([{ path: 'a.js', added: 1, removed: 1 }])
    expect(text.length).toBeLessThan(4_200)
    expect(text).toContain('\n\\ … ')
  })
})
