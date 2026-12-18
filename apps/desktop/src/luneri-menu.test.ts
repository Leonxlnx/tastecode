import { describe, expect, it } from 'vitest'
import { NATIVE_MENU_ACTIONS } from './menu-contract.js'
import {
  isLuneriKeyChord,
  isLuneriPageCommand,
  LUNERI_PAGE_COMMANDS,
  LUNERI_ZOOM_KEYS,
  luneriKeyFor,
  luneriRouteFor,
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
      'rollback',
      'toggleIsolatedSession',
    ])
  })

  it('sends Archive, Fast and Creatify as page commands', () => {
    expect(luneriRouteFor('archiveSession')).toEqual({ command: 'archiveSession' })
    expect(luneriRouteFor('toggleFastMode')).toEqual({ command: 'toggleFastMode' })
    expect(luneriRouteFor('toggleDesignMode')).toEqual({ command: 'toggleDesignMode' })
    expect(luneriRouteFor('toggleIsolatedSession')).toBeUndefined()
  })

  it('sends the commands the interface has with no key as page commands', () => {
    expect(luneriRouteFor('focusComposer')).toEqual({ command: 'focusComposer' })
    expect(luneriRouteFor('openPullRequests')).toEqual({ command: 'openPullRequests' })
    // QA round 10 (qa10c bug 6): it opened Search, chats first; it opens the project picker.
    expect(luneriRouteFor('switchProject')).toEqual({ command: 'switchProject' })
    expect(luneriRouteFor('newChat')).toEqual({ key: luneriKeyFor('newChat') })
    expect(luneriRouteFor('rollback')).toBeUndefined()
    for (const command of LUNERI_PAGE_COMMANDS) {
      expect(NATIVE_MENU_ACTIONS).toContain(command)
      expect(luneriKeyFor(command)).toBeUndefined()
    }
  })

  it('accepts only the page commands it knows', () => {
    expect(isLuneriPageCommand('nextChat')).toBe(true)
    expect(isLuneriPageCommand('rollback')).toBe(false)
    expect(isLuneriPageCommand('toString')).toBe(false)
    expect(isLuneriPageCommand({})).toBe(false)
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
