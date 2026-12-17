import { describe, expect, it } from 'vitest'
import { settingsSectionFor } from './shortcut-keys'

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
