import { describe, expect, it } from 'vitest'
import { mayHaveMath } from './math'

describe('mayHaveMath', () => {
  it('starts loading KaTeX as a formula begins, not for prices', () => {
    expect(mayHaveMath('Take the simplest convex function, $f')).toBe(true)
    expect(mayHaveMath('rate $\\et')).toBe(true)
    expect(mayHaveMath('$$')).toBe(true)
    expect(mayHaveMath('a limit \\(')).toBe(true)
    expect(mayHaveMath('It costs $5 and $10, or US$5; cost $3.')).toBe(false)
    expect(mayHaveMath('No math here.')).toBe(false)
  })
})
