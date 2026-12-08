import { describe, expect, it } from 'vitest'
import {
  interfaceMode,
  isLuneriArgument,
  LUNERI_ARGUMENT,
  rendererFolder,
} from './interface-mode.js'

describe('interfaceMode', () => {
  it('opens the new interface unless the rollback switch is exactly 1', () => {
    expect(interfaceMode({})).toBe('luneri')
    expect(interfaceMode({ TASTECODE_CLASSIC_UI: '1' })).toBe('classic')
    for (const value of ['0', '', 'true', 'yes', ' 1'])
      expect(interfaceMode({ TASTECODE_CLASSIC_UI: value })).toBe('luneri')
  })

  it('maps each mode to its own renderer build', () => {
    expect(rendererFolder('luneri')).toBe('ui')
    expect(rendererFolder('classic')).toBe('web')
  })
})

describe('isLuneriArgument', () => {
  it('finds only the exact argument main passes', () => {
    expect(isLuneriArgument(['electron', LUNERI_ARGUMENT])).toBe(true)
    expect(isLuneriArgument(['electron', '--tastecode-ui=classic'])).toBe(false)
    expect(isLuneriArgument([])).toBe(false)
  })
})
