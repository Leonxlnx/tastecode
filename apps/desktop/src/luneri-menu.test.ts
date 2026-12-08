import { describe, expect, it } from 'vitest'
import { NATIVE_MENU_ACTIONS } from './menu-contract.js'
import {
  isLuneriKeyChord,
  LUNERI_ZOOM_KEYS,
  luneriKeyFor,
  unroutedLuneriActions,
} from './luneri-menu.js'

describe('LUNERI_MENU_KEYS', () => {
  it('routes the commands the interface has to its own keys', () => {
    expect(luneriKeyFor('newChat')).toEqual({ key: 't', code: 'KeyT', primary: true })
    expect(luneriKeyFor('toggleWorkspace')).toMatchObject({ key: 'b', alt: true })
    expect(luneriKeyFor('settings')?.key).toBe(',')
    expect(luneriKeyFor('rollback')).toBeUndefined()
  })

  it('sends only chords the bridge accepts', () => {
    const routed = NATIVE_MENU_ACTIONS.map(luneriKeyFor).filter((chord) => chord !== undefined)
    expect(routed.length).toBeGreaterThan(5)
    for (const chord of [...routed, ...Object.values(LUNERI_ZOOM_KEYS)])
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
