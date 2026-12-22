import type { SavedPrompt } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { SAVED_PROMPTS_MAX, SavedPrompts } from './saved-prompts.js'

function book(value?: string) {
  let kept = value
  const told: SavedPrompt[][] = []
  const host = {
    read: () => kept,
    write: (next: string) => void (kept = next),
    changed: (prompts: SavedPrompt[]) => void told.push(prompts),
  }
  return { prompts: new SavedPrompts(host), again: () => new SavedPrompts(host), told }
}

describe('saved prompts', () => {
  it('keeps a prompt, changes it and removes it, and tells of each', () => {
    const { prompts, again, told } = book()
    const made = prompts.save({ name: 'Review', text: 'Review the diff.\nList what needs a fix.' })
    expect(again().list()).toEqual([made])
    prompts.save({ name: 'Second', text: 'Two' })
    prompts.save({ id: made.id, name: 'Review it', text: 'Review the diff.' })
    expect(
      again()
        .list()
        .map(({ name, text }) => [name, text]),
    ).toEqual([
      ['Review it', 'Review the diff.'],
      ['Second', 'Two'],
    ])
    prompts.remove(made.id)
    prompts.remove('unknown')
    expect(
      again()
        .list()
        .map((one) => one.name),
    ).toEqual(['Second'])
    expect(told).toHaveLength(4)
  })

  it('refuses to change one that is gone, and more than there is room for', () => {
    const { prompts } = book()
    expect(() => prompts.save({ id: 'gone', name: 'A', text: 'B' })).toThrow(/no longer exists/)
    for (let at = 0; at < SAVED_PROMPTS_MAX; at += 1) prompts.save({ name: `P${at}`, text: 'x' })
    expect(() => prompts.save({ name: 'One more', text: 'x' })).toThrow(/room for 200/)
  })

  it('reads what it can of a damaged list', () => {
    expect(book('not json').prompts.list()).toEqual([])
    expect(book('{"a":1}').prompts.list()).toEqual([])
    const good = { id: '1', name: 'Good', text: 'Text' }
    expect(book(JSON.stringify([{ id: 2 }, good, null])).prompts.list()).toEqual([good])
  })
})
