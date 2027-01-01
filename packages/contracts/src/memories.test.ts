import { describe, expect, it } from 'vitest'
import { ItemSchema } from './domain.js'
import { MEMORY_TEXT_MAX, MemorySchema } from './memories.js'
import { channels, methods } from './protocol.js'

const kept = { id: 1, text: 'No em dashes.', createdAt: 1, changedAt: 1 }

describe('a memory', () => {
  const text = (words: string) => MemorySchema.safeParse({ ...kept, text: words })

  it('is one line of a length that every agent can be told', () => {
    expect(text('  Nutze Umlaute: ä, ö, ü 🙂 ').data?.text).toBe('Nutze Umlaute: ä, ö, ü 🙂')
    expect(text('a'.repeat(MEMORY_TEXT_MAX)).success).toBe(true)
    expect(text('a'.repeat(MEMORY_TEXT_MAX + 1)).success).toBe(false)
    for (const words of ['', '   ', 'one\ntwo', 'one\rtwo', 'one\u2028two', 'one\u0000two'])
      expect(text(words).success).toBe(false)
  })

  it('holds for one project or, with none named, for every one', () => {
    expect(MemorySchema.parse(kept)).toEqual(kept)
    expect(MemorySchema.parse({ ...kept, projectPath: '/w/app' }).projectPath).toBe('/w/app')
    expect(MemorySchema.safeParse({ ...kept, projectPath: '' }).success).toBe(false)
  })

  it('is kept new without an id, and changed with one', () => {
    const save = methods['memories.save'].params
    expect(save.parse({ text: 'No em dashes.' })).toEqual({ text: 'No em dashes.' })
    expect(save.parse({ id: 1, text: 'x', projectPath: '/w' })).toEqual({
      id: 1,
      text: 'x',
      projectPath: '/w',
    })
    // Who said it, and when, is the server's to say.
    expect(save.parse({ ...kept, threadId: 't1' })).toEqual({ id: 1, text: 'No em dashes.' })
  })

  it('comes with the whole list, and whether memory is on', () => {
    const list = { on: false, memories: [{ ...kept, projectPath: '/gone', folderGone: true }] }
    expect(methods['memories.list'].result.parse(list)).toEqual(list)
    expect(channels['memories.changed'].parse(list)).toEqual(list)
  })

  it('has a line in the chat that an app without memories still shows as words', () => {
    const line = {
      id: 'memory-1',
      turnId: 't1',
      type: 'notice',
      status: 'completed',
      text: 'Remembered: No em dashes.',
      createdAt: 1,
    }
    expect(ItemSchema.parse(line)).toEqual(line)
    const memory = { id: 1, text: 'No em dashes.' }
    expect(ItemSchema.parse({ ...line, memory })).toEqual({ ...line, memory })
    const before = ItemSchema.omit({ memory: true })
    expect(before.parse({ ...line, memory })).toEqual(line)
  })
})
