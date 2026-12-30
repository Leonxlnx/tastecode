import type { MenuItemConstructorOptions, NativeImage } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { macMenuTemplate, type MacMenuOptions } from './mac-menu.js'
import { parseMenuBar, parseSheetQuestion, type MenuBar } from './mac-menu-bar.js'

type Item = MenuItemConstructorOptions

const BAR: MenuBar = {
  app: [{ label: 'Settings…', id: 'settings', key: 'Command+,', anywhere: true }],
  file: [
    { label: 'New Chat', id: 'new-chat', key: 'Command+N', anywhere: true },
    { line: true },
    { label: 'Close Tab', id: 'close-tab', key: 'Command+W' },
  ],
  view: [
    { label: 'Hide Sidebar', id: 'sidebar', key: 'Command+B', icon: 'sidebar.left' },
    { label: 'Terminal', id: 'tool:terminal', key: 'Command+J', on: true },
    { line: true },
    { line: true },
  ],
  chat: [{ title: 'Q&A' }, { label: 'Stop', id: 'stop', off: true }],
  agent: [
    { label: 'Mode', rows: [{ label: 'Ask first', id: 'mode:ask', on: false }] },
    { line: true },
  ],
}

function menus(options: Partial<MacMenuOptions> = {}) {
  const onPick = vi.fn()
  const items = macMenuTemplate({
    appName: 'Syntax',
    isDevelopment: false,
    bar: BAR,
    otherInFront: false,
    symbol: () => undefined,
    titles: true,
    onPick,
    onOpenDiagnostics: vi.fn(),
    onOpenLicences: vi.fn(),
    ...options,
  })
  const menu = (label: string) => items.find((one) => one.label === label)?.submenu as Item[]
  const row = (label: string, name: string) => menu(label).find((one) => one.label === name)
  return { items, menu, row, onPick }
}

const names = (items: Item[]) => items.map((one) => one.label ?? one.role ?? one.type)

describe('the Mac menu bar', () => {
  it('has the same menus before the page has said anything', () => {
    const order = ['Syntax', 'File', 'Edit', 'View', 'Go', 'Chat', 'Agent', 'Window', 'Help']
    expect(names(menus().items)).toEqual(order)
    const early = menus({ bar: {} })
    expect(names(early.items)).toEqual(order)
    expect(names(early.menu('File'))).toEqual(['New Chat', 'Close Window'])
    expect(early.menu('Chat')).toEqual([{ label: 'Not ready yet', enabled: false }])
  })

  it('has one row for full screen, whatever macOS makes of its own', () => {
    const { menu, row } = menus()
    // macOS shows its own item twice, and adds one where there is none.
    expect(menu('View').find((one) => one.role === 'togglefullscreen')?.visible).toBe(false)
    const own = row('View', 'Toggle Full Screen')
    expect(own).toMatchObject({ accelerator: 'Control+Command+F' })
    const setFullScreen = vi.fn()
    const window = { fullScreenable: true, isFullScreen: () => true, setFullScreen }
    own?.click?.({} as never, window as never, {} as never)
    expect(setFullScreen).toHaveBeenCalledWith(false)
    own?.click?.({} as never, { ...window, fullScreenable: false } as never, {} as never)
    own?.click?.({} as never, undefined, {} as never)
    expect(setFullScreen).toHaveBeenCalledTimes(1)
  })

  it('draws the page’s rows with their keys, marks and titles', () => {
    const { row, menu, onPick } = menus()
    expect(row('View', 'Hide Sidebar')?.accelerator).toBe('Command+B')
    expect(row('View', 'Terminal')).toMatchObject({ type: 'checkbox', checked: true })
    expect(row('Chat', 'Stop')).toMatchObject({ enabled: false })
    // One & would be read as the mark of a key.
    expect(menu('Chat')[0]).toEqual({ type: 'header', label: 'Q&&A' })
    expect((row('Agent', 'Mode')!.submenu as Item[])[0]).toMatchObject({ checked: false })
    const press = (byKey: boolean) =>
      row('View', 'Hide Sidebar')?.click?.({} as never, undefined, {
        triggeredByAccelerator: byKey,
      } as never)
    press(false)
    press(true)
    expect(onPick.mock.calls).toEqual([
      ['sidebar', false],
      ['sidebar', true],
    ])
  })

  it('writes a title as a grey row where macOS has none', () => {
    expect(menus({ titles: false }).menu('Chat')[0]).toEqual({ label: 'Q&&A', enabled: false })
  })

  it('leaves no line first, last or doubled', () => {
    for (const { submenu } of menus().items) {
      const rows = submenu as Item[]
      rows.forEach((one, at) => {
        if (one.type !== 'separator') return
        expect(at).toBeGreaterThan(0)
        expect(rows[at + 1]).toBeDefined()
        expect(rows[at + 1]?.type).not.toBe('separator')
      })
    }
  })

  it('closes a tab with ⌘W and the window with ⇧⌘W', () => {
    const { row } = menus()
    expect(row('File', 'Close Tab')?.accelerator).toBe('Command+W')
    expect(row('File', 'Close Window')?.accelerator).toBe('Shift+Command+W')
    expect(menus({ bar: {} }).row('File', 'Close Window')?.accelerator).toBe('Command+W')
  })

  it('leaves another window in front its own ⌘W, and only the keys that work anywhere', () => {
    const { row } = menus({ otherInFront: true })
    expect(row('File', 'Close Tab')).toBeUndefined()
    expect(row('File', 'Close Window')?.accelerator).toBe('Command+W')
    expect(row('View', 'Hide Sidebar')?.accelerator).toBeUndefined()
    expect(row('File', 'New Chat')?.accelerator).toBe('Command+N')
    expect(row('Syntax', 'Settings…')?.accelerator).toBe('Command+,')
  })

  it('draws a symbol only where there is one', () => {
    const image = {} as NativeImage
    const { row } = menus({ symbol: (name) => (name === 'sidebar.left' ? image : undefined) })
    expect(row('View', 'Hide Sidebar')?.icon).toBe(image)
    expect(row('View', 'Terminal')).not.toHaveProperty('icon')
  })

  it('has the developer’s items only while developing', () => {
    expect(menus().row('Help', 'Developer')).toBeUndefined()
    expect(menus({ isDevelopment: true }).row('Help', 'Developer')).toBeDefined()
  })
})

describe('what a page may say of the menu bar', () => {
  it('takes rows as they are', () => {
    expect(parseMenuBar(BAR)).toEqual(BAR)
    expect(parseMenuBar({})).toEqual({})
  })

  it.each([
    ['no menu bar', null],
    ['a list', []],
    ['a menu there is none of', { tools: [] }],
    ['a menu that is no list', { file: {} }],
    ['a row with nothing to do', { file: [{ label: 'New' }] }],
    ['a row that opens and does', { file: [{ label: 'New', id: 'a', rows: [] }] }],
    ['a row with something else', { file: [{ label: 'New', id: 'a', role: 'quit' }] }],
    ['an empty label', { file: [{ label: ' ', id: 'a' }] }],
    ['a long label', { file: [{ label: 'a'.repeat(161), id: 'a' }] }],
    ['a key without ⌘, ⌃, ⌥ or ⇧', { file: [{ label: 'New', id: 'a', key: 'N' }] }],
    ['a key of more', { file: [{ label: 'New', id: 'a', key: 'Command+NN' }] }],
    ['a symbol that is a path', { file: [{ label: 'New', id: 'a', icon: '../a' }] }],
    ['a mark that is no yes or no', { file: [{ label: 'New', id: 'a', on: 1 }] }],
  ])('takes nothing of %s', (_name, bar) => {
    expect(parseMenuBar(bar)).toBeUndefined()
  })

  it('takes no menu without end', () => {
    const row = { label: 'New', id: 'a' }
    expect(parseMenuBar({ file: Array(1_001).fill(row) })).toBeUndefined()
    const deep = (n: number): unknown => (n ? { label: 'More', rows: [deep(n - 1)] } : row)
    expect(parseMenuBar({ file: [deep(2)] })).toBeDefined()
    expect(parseMenuBar({ file: [deep(3)] })).toBeUndefined()
  })

  it('takes a question for the sheet only whole', () => {
    const asked = { message: 'Delete “A”?', detail: 'Its messages go.', verb: 'Delete' }
    expect(parseSheetQuestion(asked)).toEqual(asked)
    expect(parseSheetQuestion({ ...asked, verb: '' })).toBeUndefined()
    expect(parseSheetQuestion({ ...asked, more: 1 })).toBeUndefined()
    expect(parseSheetQuestion('Delete?')).toBeUndefined()
  })
})
