// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  archivable,
  creatifyBoxOf,
  MENU_COMMANDS,
  menuCommandOf,
  onMenuCommand,
  shownProjectChip,
  steppedTab,
} from './desktopMenu'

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
      'archiveSession',
      'toggleFastMode',
      'toggleDesignMode',
      'switchProject',
    ])
  })

  it('finds the project picker of the shown page’s chat box, where it can be used', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="yl-page" data-on><button class="yl-chat__chip" aria-label="Project: shop"></button>
        <button class="yl-chat__chip" aria-label="Branch: main"></button></div>
      <div class="yl-page"><button class="yl-chat__chip" aria-label="Project: other"></button></div>`
    expect(shownProjectChip(root)?.getAttribute('aria-label')).toBe('Project: shop')
    // An open chat's project is fixed: its chip is off.
    root.querySelector<HTMLButtonElement>('[data-on] .yl-chat__chip')!.disabled = true
    expect(shownProjectChip(root)).toBeNull()
    root.querySelector<HTMLButtonElement>('[data-on] .yl-chat__chip')!.disabled = false
    // The first-run sheet keeps the page.
    root
      .querySelector('[data-on]')!
      .insertAdjacentHTML('beforeend', '<div class="f-agentset-welcome"></div>')
    expect(shownProjectChip(root)).toBeNull()
    expect(shownProjectChip(null)).toBeNull()
  })

  it('flips Creatify in the chat box that is up, and none elsewhere', () => {
    expect(creatifyBoxOf('chat:abc', 'abc', false)).toBe('abc')
    expect(creatifyBoxOf('new-chat', null, false)).toBeNull()
    expect(creatifyBoxOf('settings', null, false)).toBeUndefined()
    expect(creatifyBoxOf('pull-requests', null, false)).toBeUndefined()
    // Behind the wide right panel the chat box can't be reached.
    expect(creatifyBoxOf('chat:abc', 'abc', true)).toBeUndefined()
    expect(creatifyBoxOf('new-chat', null, true)).toBeUndefined()
  })

  it('archives only a chat whose row menu offers Archive', () => {
    expect(archivable({ archived: false, status: 'idle' }, false)).toBe(true)
    expect(archivable({ archived: false, status: 'ready' }, false)).toBe(true)
    expect(archivable({ archived: false, status: 'failed' }, false)).toBe(true)
    expect(archivable({ archived: false, status: 'idle' }, true)).toBe(false)
    expect(archivable({ archived: false, status: 'running' }, false)).toBe(false)
    expect(archivable({ archived: false, status: 'waiting' }, false)).toBe(false)
    expect(archivable({ archived: true, status: 'idle' }, false)).toBe(false)
    expect(archivable({ archived: false, snoozed: 5, status: 'idle' }, false)).toBe(false)
    // At rest itself, with work that goes on after its turn on its row.
    expect(archivable({ archived: false, status: 'running', state: 'idle' }, false)).toBe(true)
    // The server keeps no archive for it (a plain browser's example).
    expect(archivable({ status: 'idle' }, false)).toBe(false)
    expect(archivable(undefined, false)).toBe(false)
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
