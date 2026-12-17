import { describe, expect, it } from 'vitest'
import { settingsSectionFor, typesCharacter } from './shortcut-keys'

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

describe('settingsSectionFor', () => {
  it('opens on the section asked for', () => {
    expect(settingsSectionFor('github', false, 'general')).toBe('github')
    expect(settingsSectionFor('github', true, 'general')).toBe('github')
  })

  it('opens anew on General, not on the section last asked for elsewhere', () => {
    expect(settingsSectionFor(undefined, false, 'general')).toBe('general')
  })

  it('keeps the shown section when asked again while open', () => {
    expect(settingsSectionFor(undefined, true, 'general')).toBeUndefined()
  })
})
