import { describe, expect, it } from 'vitest'
import { typesCharacter } from './shortcut-keys'

describe('typesCharacter', () => {
  it('treats AltGr+E (€ on a German layout) as typing on Windows', () => {
    expect(typesCharacter({ key: '€', code: 'KeyE', altKey: true }, false)).toBe(true)
    expect(typesCharacter({ key: '@', code: 'KeyQ', altKey: true }, false)).toBe(true)
  })

  it('keeps Ctrl+Alt+E and Ctrl+Alt+B a shortcut where they type their own letter', () => {
    expect(typesCharacter({ key: 'e', code: 'KeyE', altKey: true }, false)).toBe(false)
    expect(typesCharacter({ key: 'B', code: 'KeyB', altKey: true }, false)).toBe(false)
  })

  it('never treats a macOS ⌥ press as typing (⌥B is ∫ there)', () => {
    expect(typesCharacter({ key: '∫', code: 'KeyB', altKey: true }, true)).toBe(false)
  })

  it('is false without Alt and for named keys', () => {
    expect(typesCharacter({ key: '€', code: 'KeyE', altKey: false }, false)).toBe(false)
    expect(typesCharacter({ key: 'Enter', code: 'Enter', altKey: true }, false)).toBe(false)
  })
})
