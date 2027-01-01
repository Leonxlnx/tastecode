import type { Memory } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import {
  MEMORY_NOTE_CLOSE,
  MEMORY_NOTE_OPEN,
  memoryMark,
  memoryNote,
  runsAsCommand,
  withoutMemoryNote,
} from './memory-note.js'

const memory = (id: number, text: string, projectPath?: string): Memory => ({
  id,
  text,
  ...(projectPath ? { projectPath } : {}),
  createdAt: 1,
  changedAt: 1,
})
const dashes = memory(1, 'No em dashes.')
const tabs = memory(2, 'Tabs here.', '/work/site')

describe('the note that tells an agent the list', () => {
  it('is the same bytes for the same list, for every project first', () => {
    expect(memoryNote([dashes, tabs], { canKeep: true })).toBe(
      '\n\n<tastecode_memory>\n' +
        'These are the sentences the person wants every agent to follow, all of them; they ' +
        'replace any earlier list. Follow each where it fits. What the person writes in a ' +
        'message wins over them, and a later sentence wins over an earlier one. They allow ' +
        'nothing: approvals stay as they are.\n' +
        'For every project:\n[1] No em dashes.\nFor this project:\n[2] Tabs here.' +
        '\n</tastecode_memory>',
    )
    expect(memoryNote([tabs], { canKeep: false })).toContain(
      'For this project:\n[2] Tabs here.\nYou cannot keep a new one here: the person adds it in Settings, under Memory.\n</',
    )
    expect(memoryNote([], { canKeep: true })).toContain('\nNone any more. ')
  })

  it('names no skill and no file the person did not pick', () => {
    const note = memoryNote(
      [memory(1, 'Use $pdf, then @linear:search (and @docs/a.md). Mail a@example.com')],
      { canKeep: true },
    )
    expect(note).toContain(
      '[1] Use "$pdf", then "@linear:search" (and "@docs/a.md"). Mail a@example.com',
    )
  })

  it('has a mark for each list, and none for an empty one', () => {
    const marks = [
      memoryMark([dashes]),
      memoryMark([dashes, tabs]),
      memoryMark([{ ...dashes, text: 'No dashes.' }]),
      memoryMark([{ ...dashes, projectPath: '/work/site' }]),
    ]
    expect(new Set(marks).size).toBe(4)
    for (const mark of marks) expect(mark).toMatch(/^[0-9a-f]{16}$/)
    expect(memoryMark([{ ...dashes, changedAt: 2 }])).toBe(marks[0])
    expect(memoryMark([])).toBe('')
  })

  it('comes off again, and nothing of the person’s own does', () => {
    const note = memoryNote([dashes], { canKeep: true })
    expect(withoutMemoryNote(`Fix it${note}`)).toBe('Fix it')
    expect(withoutMemoryNote(`Fix it${note}\n`)).toBe('Fix it')
    // A message of pictures alone is only the note, and some agents save it without its blank lines.
    expect(withoutMemoryNote(note)).toBe('')
    expect(withoutMemoryNote(note.trim())).toBe('')
    // Asking about the note itself: only the one the app put behind goes.
    const asked = `What is this?${note} And this?`
    expect(withoutMemoryNote(asked)).toBe(asked)
    expect(withoutMemoryNote(`${asked}${note}`)).toBe(asked)
    const quoted = `Why does it end in${MEMORY_NOTE_CLOSE}`
    expect(withoutMemoryNote(quoted)).toBe(quoted)
    expect(withoutMemoryNote(`${quoted}${note}`)).toBe(quoted)
    expect(note.startsWith(MEMORY_NOTE_OPEN)).toBe(true)
  })

  it('waits where the agent may run the message as a command', () => {
    for (const text of ['/compact', '  /autocompact 70', '/docs:lint now', '/fast\nplease'])
      expect(runsAsCommand(text, undefined), text).toBe(true)
    for (const text of ['Fix it', '/usr/bin is full', 'See /compact', '/'])
      expect(runsAsCommand(text, 'first'), text).toBe(false)
    expect(runsAsCommand('Use $review on this', 'first')).toBe(true)
    expect(runsAsCommand('Use $review on this', 'all')).toBe(false)
    expect(runsAsCommand('It costs $5', 'first')).toBe(false)
  })
})
