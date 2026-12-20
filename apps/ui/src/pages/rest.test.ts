import { describe, expect, it } from 'vitest'
import { recentFirst, rests } from './rest'

const tabs = ['a', 'b', 'c', 'd'].map((id) => ({ id }))

describe('which chat tabs rest', () => {
  it('keeps the tab in front and the tab just left whole', () => {
    let recent = ['a']
    for (const on of ['b', 'c', 'd']) recent = recentFirst(recent, on, tabs)
    expect(recent).toEqual(['d', 'c', 'b', 'a'])
    expect(tabs.map(({ id }) => rests(recent, id))).toEqual([true, true, false, false])
  })

  it('going back and forth between two tabs never rests either (Ctrl+Tab, Ctrl+1/2)', () => {
    let recent = ['a', 'b', 'c']
    for (const on of ['b', 'a', 'b', 'a']) {
      recent = recentFirst(recent, on, tabs)
      expect(rests(recent, 'a') || rests(recent, 'b')).toBe(false)
    }
  })

  it('drops closed tabs from the order', () => {
    expect(recentFirst(['b', 'x', 'a'], 'c', tabs)).toEqual(['c', 'b', 'a'])
  })
})
