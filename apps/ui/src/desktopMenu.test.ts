// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { MENU_COMMANDS, menuCommandOf, onMenuCommand, steppedTab } from './desktopMenu'

const message = (data: unknown, source: unknown = window) =>
  ({ data, source }) as unknown as MessageEvent

describe('desktop menu commands', () => {
  it('takes only known commands posted by this window', () => {
    expect(menuCommandOf(message({ type: 'tastecode:menu', command: 'nextChat' }))).toBe('nextChat')
    expect(menuCommandOf(message({ type: 'tastecode:menu', command: 'rollback' }))).toBeUndefined()
    expect(menuCommandOf(message({ type: 'other', command: 'nextChat' }))).toBeUndefined()
    expect(menuCommandOf(message('tastecode:menu'))).toBeUndefined()
    expect(menuCommandOf(message(null))).toBeUndefined()
    expect(
      menuCommandOf(message({ type: 'tastecode:menu', command: 'nextChat' }, {})),
    ).toBeUndefined()
  })

  it('hears a command the window is sent until it stops listening', async () => {
    const heard = vi.fn()
    const stop = onMenuCommand(heard)
    const arrived = () =>
      new Promise<void>((resolve) =>
        window.addEventListener('message', () => resolve(), { once: true }),
      )
    let next = arrived()
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'tastecode:menu', command: 'openPullRequests' },
        source: window,
      }),
    )
    await next
    expect(heard).toHaveBeenCalledExactlyOnceWith('openPullRequests')
    stop()
    next = arrived()
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'tastecode:menu', command: 'focusComposer' },
        source: window,
      }),
    )
    await next
    expect(heard).toHaveBeenCalledOnce()
  })

  it('knows the commands the desktop shell sends', () => {
    // apps/desktop/src/luneri-menu.ts LUNERI_PAGE_COMMANDS
    expect(MENU_COMMANDS).toEqual([
      'focusComposer',
      'previousChat',
      'nextChat',
      'toggleSessionPin',
      'newProject',
      'openPullRequests',
    ])
  })

  it('steps through the tabs round the ends', () => {
    const pages = {
      tabs: [
        { id: 'a', page: 'new-chat' },
        { id: 'b', page: 'chat:1' },
        { id: 'c', page: 'settings' },
      ],
      on: 'a',
    }
    expect(steppedTab(pages, 1)?.on).toBe('b')
    expect(steppedTab(pages, -1)?.on).toBe('c')
    expect(steppedTab({ ...pages, on: 'c' }, 1)?.on).toBe('a')
    expect(steppedTab({ tabs: [pages.tabs[0]!], on: 'a' }, 1)).toBeNull()
  })
})
