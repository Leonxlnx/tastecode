// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserTab } from '../panel/Browser'

// The window's shell without its heavy parts: the top tabs and their pages are under test.
const nothing = () => null
vi.mock('../chat/ChatView', () => ({ ChatView: nothing }))
vi.mock('../Composer', () => ({ Composer: nothing }))
vi.mock('../ChatList', () => ({ ChatList: nothing }))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
vi.mock('../Palette', () => ({ Palette: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../UpdateButton', () => ({ UpdateButton: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))
// The Browser itself has its own tests (panel/BrowserTab.test.tsx): here, what a tab gives it.
const browsers = vi.hoisted(() => ({ made: 0, tabs: new Map<number, BrowserTab>() }))
vi.mock('../panel/Browser', async () => {
  const { useState } = await import('react')
  return {
    BrowserPane: ({ active, tab }: { active: boolean; tab?: BrowserTab }) => {
      const [n] = useState(() => ++browsers.made)
      if (tab) browsers.tabs.set(n, tab)
      return (
        <div
          className="stub-browser"
          data-n={n}
          data-active={String(active)}
          data-start={tab?.start.url ?? ''}
          data-session={tab?.start.session ?? ''}
        />
      )
    },
  }
})

// The Terminal has its own tests: here, whether a tab's Terminal is mounted and active. Its
// shell closes when it unmounts (Terminal.tsx), which the tab's close does.
const terminals = vi.hoisted(() => ({ made: 0, gone: 0 }))
vi.mock('../panel/Terminal', async () => {
  const { useEffect, useState } = await import('react')
  return {
    TerminalPane: ({ active }: { active: boolean }) => {
      const [n] = useState(() => ++terminals.made)
      useEffect(
        () => () => {
          terminals.gone += 1
        },
        [],
      )
      return <div className="stub-terminal" data-n={n} data-active={String(active)} />
    },
  }
})

const { NewDesign } = await import('./NewDesign')
const { askTab } = await import('../tabAsk')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

beforeEach(() => {
  localStorage.clear()
  browsers.made = 0
  browsers.tabs.clear()
  terminals.made = 0
  terminals.gone = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const MAC = /Mac/.test(navigator.platform)
const press = (key: string, extra: Partial<KeyboardEventInit> = {}) =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code: /^\d$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`,
        ctrlKey: !MAC || key === 'Tab',
        metaKey: MAC && key !== 'Tab',
        bubbles: true,
        cancelable: true,
        ...extra,
      }),
    )
  })

// A tab's words, as its close button names it (the label itself draws its words twice while
// they swap).
const nameOf = (tab: Element | null | undefined) =>
  tab
    ?.querySelector('.yl-ptab__close')
    ?.getAttribute('aria-label')
    ?.replace(/^Close /, '')
const labels = () =>
  [...document.querySelectorAll<HTMLElement>('.yl-mtabs .yl-ptab:not([data-leaving])')]
    .sort((a, b) => Number(a.style.order) - Number(b.style.order))
    .map(nameOf)
const onLabel = () => nameOf(document.querySelector('.yl-mtabs .yl-ptab[data-on]'))
const stubs = () => [...host.querySelectorAll<HTMLElement>('.stub-browser')]
const saved = () =>
  JSON.parse(localStorage.getItem('yolren.tabs') ?? 'null') as {
    tabs: { page: string; state?: Record<string, unknown> }[]
    on: number
  }
const start = () => act(async () => root.render(<NewDesign />))
const pickNew = async (label: string) => {
  await act(async () =>
    document.querySelector<HTMLButtonElement>('.yl-mtabs button[aria-label="New tab"]')!.click(),
  )
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
    one.textContent?.includes(label),
  )
  expect(option, `the new tab's choice offers ${label}`).toBeTruthy()
  await act(async () => option!.click())
}

describe('the new tab choice', () => {
  it('offers New chat, Browser and Terminal', async () => {
    await start()
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.yl-mtabs button[aria-label="New tab"]')!.click(),
    )
    const options = [...document.querySelectorAll('[role="option"]')].map((one) =>
      one.textContent?.replace(/(Ctrl T|⌘T)$/, ''),
    )
    expect(options).toEqual(['New chat', 'Browser', 'Terminal'])
  })

  it('opens a Browser tab on its start page, up and in front', async () => {
    await start()
    await pickNew('Browser')
    expect(labels()).toEqual(['New chat', 'Browser'])
    expect(onLabel()).toBe('Browser')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['active']).toBe('true')
    expect(stubs()[0]!.dataset['start']).toBe('')
    expect(host.querySelector('.nd-body[data-page="browser"][data-on]')).toBeTruthy()
  })

  it('opens New chat from its first choice, and New tab’s key still opens New chat at once', async () => {
    await start()
    await pickNew('New chat')
    await press('t')
    expect(labels()).toEqual(['New chat', 'New chat', 'New chat'])
    expect(stubs()).toHaveLength(0)
  })
})

describe('a Browser tab among the others', () => {
  it('takes its title from its page and saves its address', async () => {
    await start()
    await pickNew('Browser')
    await act(async () =>
      browsers.tabs.get(1)!.onPage({ url: 'http://127.0.0.1:4941/a', session: 'user', title: 'A' }),
    )
    expect(onLabel()).toBe('A')
    expect(saved().tabs[1]).toEqual({
      page: 'browser',
      state: { url: 'http://127.0.0.1:4941/a', session: 'user', title: 'A' },
    })
    // Back on its start page: Browser again, no address saved.
    await act(async () => browsers.tabs.get(1)!.onPage({}))
    expect(onLabel()).toBe('Browser')
    expect(saved().tabs[1]).toEqual({ page: 'browser' })
  })

  it('stays mounted, and not active, while another tab is up; the keys step over it', async () => {
    await start()
    await pickNew('Browser')
    await press('t')
    expect(onLabel()).toBe('New chat')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['active']).toBe('false')
    // Ctrl+Tab round the ends, Ctrl+Shift+Tab back, Ctrl+2 to it.
    await press('Tab')
    expect(onLabel()).toBe('New chat')
    await press('Tab', { shiftKey: true })
    expect(onLabel()).toBe('New chat')
    await press('2')
    expect(onLabel()).toBe('Browser')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['n']).toBe('1')
    expect(stubs()[0]!.dataset['active']).toBe('true')
  })

  it('closes with the window’s close key, and the last tab closed leaves New chat', async () => {
    await start()
    await pickNew('Browser')
    await press('w')
    expect(labels()).toEqual(['New chat'])
    expect(stubs()).toHaveLength(0)
    await pickNew('Browser')
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('.yl-mtabs button[aria-label="Close New chat"]')!
        .click(),
    )
    expect(labels()).toEqual(['Browser'])
    await press('w')
    expect(labels()).toEqual(['New chat'])
  })

  it('comes back after a restart on its address, in its session', async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [
          { page: 'chat:abc' },
          {
            page: 'browser',
            state: { url: 'http://127.0.0.1:4941/b', session: 'agent', title: 'B' },
          },
          { page: 'browser' },
        ],
        on: 1,
      }),
    )
    await start()
    expect(labels()).toEqual(['Chat', 'B', 'Browser'])
    expect(onLabel()).toBe('B')
    expect(stubs()).toHaveLength(1)
    expect(stubs()[0]!.dataset['start']).toBe('http://127.0.0.1:4941/b')
    expect(stubs()[0]!.dataset['session']).toBe('agent')
  })
})

describe('a tab asked for elsewhere', () => {
  it('opens after the one up when the Browser pane moves its page up', async () => {
    await start()
    await press('t')
    await act(
      async () => void document.querySelector<HTMLButtonElement>('.yl-mtabs [role="tab"]')!.click(),
    )
    await act(
      async () =>
        void askTab({
          page: 'browser',
          state: { url: 'http://127.0.0.1:4941/m', session: 'user' },
        }),
    )
    expect(labels()).toEqual(['New chat', '127.0.0.1:4941', 'New chat'])
    expect(onLabel()).toBe('127.0.0.1:4941')
    expect(stubs()[0]!.dataset['start']).toBe('http://127.0.0.1:4941/m')
  })

  it('opens a link’s Open in Tab in the user’s session', async () => {
    await start()
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'tastecode:open-tab', url: 'http://127.0.0.1:4941/link' },
          source: window,
        }),
      )
    })
    expect(stubs()[0]!.dataset['start']).toBe('http://127.0.0.1:4941/link')
    expect(stubs()[0]!.dataset['session']).toBe('user')
  })

  it('ignores a message that is not the shell’s, or not a web address', async () => {
    await start()
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'tastecode:open-tab', url: 'http://127.0.0.1:4941/x' },
        }),
      )
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'tastecode:open-tab', url: 'file:///C:/Windows' },
          source: window,
        }),
      )
    })
    expect(labels()).toEqual(['New chat'])
  })

  it('opens nothing for a kind this window does not know', async () => {
    await start()
    await act(async () => void askTab({ page: 'nowhere' }))
    expect(labels()).toEqual(['New chat'])
  })
})

describe('a Terminal tab', () => {
  const terms = () => [...host.querySelectorAll<HTMLElement>('.stub-terminal')]

  it('opens from the new tab choice, up and active', async () => {
    await start()
    await pickNew('Terminal')
    expect(labels()).toEqual(['New chat', 'Terminal'])
    expect(onLabel()).toBe('Terminal')
    expect(terms()).toHaveLength(1)
    expect(terms()[0]!.dataset['active']).toBe('true')
    expect(host.querySelector('.nd-body[data-page="terminal"][data-on]')).toBeTruthy()
  })

  it('keeps its shells while another tab is up, and closes them when it closes', async () => {
    await start()
    await pickNew('Terminal')
    await pickNew('Browser')
    expect(terms()).toHaveLength(1)
    expect(terms()[0]!.dataset['active']).toBe('false')
    await press('2')
    expect(terms()[0]!.dataset['n']).toBe('1')
    expect(terms()[0]!.dataset['active']).toBe('true')
    await press('w')
    expect(terms()).toHaveLength(0)
    expect(terminals.gone).toBe(1)
  })

  it('ten tabs of mixed kinds come back after a restart in their order', async () => {
    await start()
    for (const kind of ['Browser', 'Terminal', 'New chat', 'Browser', 'Terminal', 'Browser'])
      await pickNew(kind)
    await press('t')
    await press('t')
    await act(async () => void askTab({ page: 'browser', state: { url: 'https://example.com/' } }))
    expect(labels()).toHaveLength(10)
    const before = labels()
    await act(async () => root.unmount())
    root = createRoot(host)
    await start()
    expect(labels()).toEqual(before)
  })
})
