import { describe, expect, it } from 'vitest'
import { NATIVE_MENU_ACTIONS } from './menu-contract.js'
import {
  isLuneriKeyChord,
  LUNERI_MENU_KEYS,
  LUNERI_ZOOM_KEYS,
  unroutedLuneriActions,
} from './luneri-menu.js'

describe('LUNERI_MENU_KEYS', () => {
  it('routes the commands the interface has to its own keys', () => {
    expect(LUNERI_MENU_KEYS.newChat).toEqual({ key: 't', code: 'KeyT', primary: true })
    expect(LUNERI_MENU_KEYS.toggleWorkspace).toMatchObject({ key: 'b', alt: true })
    expect(LUNERI_MENU_KEYS.settings?.key).toBe(',')
  })

  it('sends only chords the bridge accepts', () => {
    for (const chord of [...Object.values(LUNERI_MENU_KEYS), ...Object.values(LUNERI_ZOOM_KEYS)])
      expect(isLuneriKeyChord(chord)).toBe(true)
  })

  it('lists what stays without a command in the interface', () => {
    expect(unroutedLuneriActions(NATIVE_MENU_ACTIONS)).toEqual([
      'focusComposer',
      'previousChat',
      'nextChat',
      'toggleSessionPin',
      'archiveSession',
      'rollback',
      'switchProject',
      'newProject',
      'openPullRequests',
      'toggleFastMode',
      'toggleDesignMode',
      'toggleIsolatedSession',
    ])
  })
})

describe('isLuneriKeyChord', () => {
  it('refuses anything that is not a small known chord', () => {
    expect(isLuneriKeyChord({ key: 'Enter', code: 'Enter', primary: true })).toBe(false)
    expect(isLuneriKeyChord({ key: 't', code: 'KeyT' })).toBe(false)
    expect(isLuneriKeyChord({ key: 't', code: 'KeyT', primary: true, extra: 1 })).toBe(false)
    expect(isLuneriKeyChord({ key: 't', code: 'KeyT', primary: true, shift: false })).toBe(false)
    expect(isLuneriKeyChord(null)).toBe(false)
  })
})
