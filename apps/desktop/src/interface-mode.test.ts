import { describe, expect, it } from 'vitest'
import { isLuneriArgument, LUNERI_ARGUMENT } from './interface-mode.js'

describe('isLuneriArgument', () => {
  it('finds only the exact argument main passes', () => {
    expect(isLuneriArgument(['electron', LUNERI_ARGUMENT])).toBe(true)
    expect(isLuneriArgument(['electron', '--tastecode-ui=classic'])).toBe(false)
    expect(isLuneriArgument([])).toBe(false)
  })
})
