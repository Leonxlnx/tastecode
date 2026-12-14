import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { createApplicationMenuTemplate } from './app-menu.js'
import { luneriRouteFor, unroutedLuneriActions } from './luneri-menu.js'
import { NATIVE_MENU_ACTIONS, type NativeMenuAction } from './menu-contract.js'

const hidden = new Set(unroutedLuneriActions(NATIVE_MENU_ACTIONS))

function template(isMacOS: boolean, hiddenActions?: ReadonlySet<NativeMenuAction>) {
  const onAction = vi.fn()
  const items = createApplicationMenuTemplate({
    appName: 'Taste Code',
    isMacOS,
    isDevelopment: false,
    shortcuts: {},
    onAction,
    onZoom: vi.fn(),
    onOpenDiagnostics: vi.fn(),
    pageOwnsKeys: hiddenActions !== undefined,
    ...(hiddenActions ? { hiddenActions } : {}),
  })
  return { items, onAction }
}

function menuItems(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? menuItems(item.submenu) : []),
  ])
}

const labels = (items: MenuItemConstructorOptions[]) =>
  menuItems(items).map((item) => item.label ?? item.role ?? item.type)

describe('application menu in the luneri interface', () => {
  it.each([true, false])('has no item that does nothing there (macOS: %s)', (isMacOS) => {
    const { items, onAction } = template(isMacOS, hidden)
    for (const item of menuItems(items))
      item.click?.(item as never, undefined, { triggeredByAccelerator: false } as never)
    const reached = onAction.mock.calls.map(([action]) => action as NativeMenuAction)
    expect(reached.length).toBeGreaterThan(0)
    for (const action of reached) expect(luneriRouteFor(action)).toBeDefined()
    expect(new Set(reached)).toEqual(
      new Set(NATIVE_MENU_ACTIONS.filter((action) => !hidden.has(action))),
    )
  })

  it('leaves out the hidden items, the menu they empty and the separators they strand', () => {
    const { items } = template(false, hidden)
    for (const label of ['Open Restore Points…', 'Toggle Isolated Checkout'])
      expect(labels(items)).not.toContain(label)
    expect(items.map((item) => item.label ?? item.role)).toEqual([
      'File',
      'Edit',
      'View',
      'Chat',
      'Workspace',
      'Window',
      'help',
    ])
    for (const menu of items) {
      const submenu = menu.submenu as MenuItemConstructorOptions[]
      expect(submenu[0]?.type).not.toBe('separator')
      expect(submenu.at(-1)?.type).not.toBe('separator')
      submenu.forEach((item, at) => {
        if (item.type === 'separator') expect(submenu[at + 1]?.type).not.toBe('separator')
      })
    }
    const chat = (items.find((menu) => menu.label === 'Chat')?.submenu ??
      []) as MenuItemConstructorOptions[]
    expect(chat.map((item) => item.label ?? item.type)).toEqual([
      'Focus Composer',
      'Stop Response',
      'separator',
      'Previous Chat',
      'Next Chat',
      'separator',
      'Pin or Unpin Chat',
      'Archive Chat',
    ])
    const workspace = (items.find((menu) => menu.label === 'Workspace')?.submenu ??
      []) as MenuItemConstructorOptions[]
    expect(workspace.map((item) => item.label ?? item.type)).toEqual([
      'Toggle Fast Mode',
      'Toggle Creatify',
    ])
  })

  it('keeps every item in the classic interface', () => {
    const classic = template(false).items
    expect(labels(classic)).toContain('Open Restore Points…')
    expect(classic.map((item) => item.label ?? item.role)).toContain('Workspace')
  })
})
