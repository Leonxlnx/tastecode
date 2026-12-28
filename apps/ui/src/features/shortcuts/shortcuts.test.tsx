// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ownPress,
  panelKeyRows,
  resetKey,
  whoHas,
  windowChords,
  windowKeyGroups,
} from '../../appKeys'
import {
  chooseKeys,
  chosenFrom,
  chosenInTerminal,
  chosenKeys,
  keyLabel,
  resetKeys,
  useKeys,
  type Choices,
} from './keys'
import { ShortcutsPage } from './ShortcutsPage'

const MAC = navigator.userAgent.includes('Mac')

/** A press with the app's own modifier (⌘ on a Mac, Ctrl elsewhere). */
const press = (key: string, code: string, more: KeyboardEventInit = {}) =>
  new KeyboardEvent('keydown', {
    key,
    code,
    ctrlKey: !MAC,
    metaKey: MAC,
    bubbles: true,
    cancelable: true,
    ...more,
  })

const choose = (id: 'search' | 'sidebar' | 'nextTab', e: KeyboardEvent) =>
  chooseKeys({ [id]: chosenFrom(e)! })

beforeEach(() => resetKeys())
afterEach(() => {
  cleanup()
  resetKeys()
  localStorage.clear()
})

describe('a key the person chose', () => {
  it('acts as the one its shortcut comes with, which then means nothing', () => {
    choose('sidebar', press('L', 'KeyL', { shiftKey: true }))
    expect(ownPress(press('L', 'KeyL', { shiftKey: true }))).toMatchObject({
      key: 'b',
      code: 'KeyB',
      ctrlKey: !MAC,
      metaKey: MAC,
      shiftKey: false,
      altKey: false,
    })
    expect(ownPress(press('b', 'KeyB'))).toBeNull()
    // Every other shortcut is as it was.
    const search = press('k', 'KeyK')
    expect(ownPress(search)).toBe(search)
    const panel = press('b', 'KeyB', { altKey: true })
    expect(ownPress(panel)).toBe(panel)
  })

  it('stops the press it was made from', () => {
    choose('sidebar', press('l', 'KeyL'))
    const e = press('l', 'KeyL')
    ownPress(e)!.preventDefault()
    expect(e.defaultPrevented).toBe(true)
  })

  it('works by its place on the keyboard, in any layout', () => {
    choose('sidebar', press('l', 'KeyL'))
    expect(ownPress(press('д', 'KeyL'))).toMatchObject({ key: 'b' })
  })

  it('leaves the items of the desktop’s menu as they are', () => {
    choose('sidebar', press('l', 'KeyL'))
    const item = press('b', 'KeyB', { detail: 1 })
    expect(ownPress(item)).toBe(item)
  })

  it('leaves other alphabets the letter that stands on the key', () => {
    expect(ownPress(press('л', 'KeyK'))).toMatchObject({ key: 'k', code: 'KeyK' })
    // Latin layouts have their letters elsewhere: the letter counts, not the place.
    const own = press('y', 'KeyZ')
    expect(ownPress(own)).toBe(own)
  })

  it('goes from every shortcut that had it when its own takes it back', () => {
    chooseKeys({ search: null, sidebar: chosenFrom(press('k', 'KeyK'))! })
    chooseKeys({ nextTab: chosenFrom(press('b', 'KeyB'))!, waiting: null })
    resetKey('search')
    // Search has Ctrl K, so the sidebar has Ctrl B, so the next tab has Ctrl Tab again.
    expect(chosenKeys()).toEqual({ waiting: null })
  })

  it('can be the one another shortcut had, once that one has none', () => {
    chooseKeys({ search: null, sidebar: chosenFrom(press('k', 'KeyK'))! })
    expect(ownPress(press('k', 'KeyK'))).toMatchObject({ key: 'b' })
    expect(ownPress(press('b', 'KeyB'))).toBeNull()
  })

  it('leaves every press alone while nothing was chosen', () => {
    const e = press('b', 'KeyB')
    expect(ownPress(e)).toBe(e)
  })

  it('is what a Browser page gives up for a tab key', () => {
    choose('nextTab', press('PageDown', 'PageDown'))
    expect(windowChords()).toContainEqual({
      mod: 'primary',
      code: 'PageDown',
      shift: false,
      alt: false,
    })
    expect(windowChords()).not.toContainEqual({ mod: 'control', key: 'tab' })
  })

  it('is the app’s in a Terminal too, but a plain Ctrl and a letter stays the shell’s', () => {
    const wide = press('L', 'KeyL', { shiftKey: true })
    expect(chosenInTerminal(wide)).toBe(false)
    choose('sidebar', wide)
    expect(chosenInTerminal(wide)).toBe(true)
    const plain = press('l', 'KeyL')
    choose('sidebar', plain)
    // ⌘ and a letter means nothing to a shell.
    expect(chosenInTerminal(plain)).toBe(MAC)
    const stop = press('c', 'KeyC', { ctrlKey: true, metaKey: false })
    choose('sidebar', stop)
    expect(chosenInTerminal(stop)).toBe(false)
  })

  it('stays after a restart, and a damaged list changes nothing', async () => {
    choose('sidebar', press('l', 'KeyL'))
    vi.resetModules()
    const again = await import('./keys')
    expect(keyLabel(again.chosenKeys().sidebar!)).toBe(MAC ? '⌘L' : 'Ctrl L')
    localStorage.setItem('yolren.keys', '{"sidebar":{"mod":"hyper"},"search":null,"x":7}')
    vi.resetModules()
    expect((await import('./keys')).chosenKeys()).toEqual({ search: null })
  })
})

describe('a key on the page', () => {
  it('is one cap each, with the words between two presses beside them', async () => {
    const { capsOf } = await import('./ShortcutsPage')
    expect(capsOf('⇧⌘A')).toEqual(['⇧', '⌘', 'A'])
    expect(capsOf('Ctrl Shift A')).toEqual(['Ctrl', 'Shift', 'A'])
    expect(capsOf('⌘')).toEqual(['⌘'])
    expect(capsOf('esc')).toEqual(['esc'])
  })
})

describe('what can be a shortcut', () => {
  it('needs Ctrl or ⌘ and a key that edits nothing', () => {
    const plain = { ctrlKey: false, metaKey: false }
    expect(chosenFrom(press('l', 'KeyL', plain))).toBeUndefined()
    expect(chosenFrom(press('Enter', 'Enter'))).toBeUndefined()
    expect(chosenFrom(press('ArrowLeft', 'ArrowLeft'))).toBeUndefined()
    expect(chosenFrom(press('l', 'KeyL', { ctrlKey: true, metaKey: true }))).toBeUndefined()
  })

  it.skipIf(MAC)('is not a press that types a character (AltGr)', () => {
    expect(chosenFrom(press('€', 'KeyE', { altKey: true }))).toBeUndefined()
    expect(chosenFrom(press('e', 'KeyE', { altKey: true }))).toBeDefined()
  })

  it('is named by its key, not by what Shift makes of it', () => {
    const name = (e: KeyboardEvent) => chosenFrom(e)?.name
    expect(name(press('!', 'Digit1', { shiftKey: true }))).toBe('1')
    expect(name(press('L', 'KeyL', { shiftKey: true }))).toBe('L')
    expect(name(press('ö', 'Semicolon'))).toBe('Ö')
    expect(name(press('ß', 'Minus'))).toBe('ß')
  })

  it('says what already has it', () => {
    expect(whoHas(press('k', 'KeyK'), 'sidebar')).toMatchObject({ id: 'search', label: 'Search' })
    expect(whoHas(press('k', 'KeyK'), 'search')).toBeUndefined()
    const copy = whoHas(press('c', 'KeyC'), 'sidebar')
    expect(copy?.label).toBe('Copy')
    expect(copy?.id).toBeUndefined()
    // In a Terminal, and on a keyboard with other letters.
    expect(whoHas(press('C', 'KeyC', { shiftKey: true }), 'sidebar')?.label).toBe('Copy')
    expect(whoHas(press('с', 'KeyC'), 'sidebar')?.label).toBe('Copy')
    expect(whoHas(press('л', 'KeyK'), 'sidebar')?.id).toBe('search')
    // A number goes to a tab: that one can't be given up.
    expect(whoHas(press('3', 'Digit3'), 'sidebar')?.id).toBeUndefined()
    expect(whoHas(press('3', 'Digit3'), 'sidebar')?.label).toBe('Go to a tab')
    expect(whoHas(press('l', 'KeyL'), 'sidebar')?.label).toBe('Address field in the Browser')
    expect(whoHas(press('L', 'KeyL', { shiftKey: true }), 'sidebar')).toBeUndefined()
  })
})

const groups = (chosen: Choices) => [
  ...windowKeyGroups(chosen),
  { name: 'Right panel', rows: panelKeyRows(chosen) },
]

/** Stands for any button that shows a shortcut. */
function Hint() {
  return <i data-hint>{useKeys()('sidebar', 'own') ?? 'none'}</i>
}

describe('Settings › Keyboard shortcuts', () => {
  const open = () => {
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    const ui = render(
      <>
        <ShortcutsPage groups={groups} />
        <Hint />
        <button>Elsewhere</button>
      </>,
    )
    const key = (label: string) =>
      ui.getByRole('button', { name: new RegExp(`^${label}: .*Change$`) })
    const send = (e: KeyboardEvent) => act(() => void document.activeElement!.dispatchEvent(e))
    return {
      ui,
      key,
      send,
      heard,
      hint: () => ui.container.querySelector('[data-hint]')!.textContent,
      end: () => document.removeEventListener('keydown', heard),
    }
  }
  const SIDEBAR = 'Open or close the sidebar'
  /** The keys as they are drawn, a cap each. */
  const caps = (of: HTMLElement) => [...of.querySelectorAll('kbd')].map((one) => one.textContent)

  it('takes the next keys, shows them everywhere, and gives the old ones back', () => {
    const { ui, key, send, heard, hint, end } = open()
    expect(ui.queryByRole('button', { name: 'Reset all' })).toBeNull()
    fireEvent.click(key(SIDEBAR))
    expect(document.activeElement?.textContent).toBe('Press keys')
    // What it says needs the room: a second line would push the rows below down.
    const row = document.activeElement!.closest('.yl-set__keyrow')!
    expect(row.firstElementChild!.textContent).toBe(SIDEBAR)
    send(press('Control', 'ControlLeft'))
    send(press('u', 'KeyU'))
    // The keys were a choice: nothing in the window acted on them.
    expect(heard).not.toHaveBeenCalled()
    expect(caps(key(SIDEBAR))).toEqual([MAC ? '⌘' : 'Ctrl', 'U'])
    expect(document.activeElement).toBe(key(SIDEBAR))
    expect(hint()).toBe(MAC ? '⌘U' : 'Ctrl U')
    fireEvent.click(ui.getByRole('button', { name: `Reset ${SIDEBAR}` }))
    expect(caps(key(SIDEBAR))).toEqual([MAC ? '⌘' : 'Ctrl', 'B'])
    expect(hint()).toBe('own')
    expect(localStorage.getItem('yolren.keys')).toBeNull()
    end()
  })

  it('says what has the keys already, and takes them in one press', () => {
    const { ui, key, send, end } = open()
    fireEvent.click(key(SIDEBAR))
    send(press('k', 'KeyK'))
    expect(ui.getByRole('status').textContent).toBe(
      `${MAC ? '⌘K' : 'Ctrl K'} is used for “Search”.`,
    )
    fireEvent.click(ui.getByRole('button', { name: 'Use it here' }))
    expect(caps(key(SIDEBAR))).toEqual([MAC ? '⌘' : 'Ctrl', 'K'])
    expect(within(key('Search')).getByText('None')).toBeTruthy()
    fireEvent.click(ui.getByRole('button', { name: 'Reset all' }))
    expect(document.activeElement).toBe(key('Search'))
    expect(caps(key('Search'))).toEqual([MAC ? '⌘' : 'Ctrl', 'K'])
    end()
  })

  it('never offers the keys a text needs', () => {
    const { ui, key, send, end } = open()
    fireEvent.click(key(SIDEBAR))
    send(press('c', 'KeyC'))
    expect(ui.getByRole('status').textContent).toMatch(/is used for “Copy”\.$/)
    expect(ui.queryByRole('button', { name: 'Use it here' })).toBeNull()
    send(press('x', 'KeyX', { ctrlKey: false, metaKey: false }))
    expect(ui.getByRole('status').textContent).toMatch(/^Use /)
    end()
  })

  it('Escape and a press elsewhere change nothing; Backspace takes the key away', () => {
    const { ui, key, send, heard, hint, end } = open()
    const plain = { ctrlKey: false, metaKey: false }
    fireEvent.click(key(SIDEBAR))
    send(press('Escape', 'Escape', plain))
    expect(document.activeElement).toBe(key(SIDEBAR))
    // Settings would have closed with it.
    expect(heard).not.toHaveBeenCalled()
    fireEvent.click(key(SIDEBAR))
    act(() => ui.getByRole('button', { name: 'Elsewhere' }).focus())
    expect(caps(key(SIDEBAR))).toEqual([MAC ? '⌘' : 'Ctrl', 'B'])
    expect(hint()).toBe('own')
    fireEvent.click(key(SIDEBAR))
    send(press('Backspace', 'Backspace', plain))
    expect(within(key(SIDEBAR)).getByText('None')).toBeTruthy()
    expect(hint()).toBe('none')
    expect(ownPress(press('b', 'KeyB'))).toBeNull()
    end()
  })
})
