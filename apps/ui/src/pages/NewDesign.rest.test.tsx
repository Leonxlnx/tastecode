// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Only chat tabs rest (pages/rest.ts, ChatView's `resting`): a Browser tab further back would
// load its page again and a Terminal tab would lose its screen, so neither is ever handed the
// resting flag or unmounted for it. Here, among chats, a Browser and a Terminal tab.
const nothing = () => null
const made = vi.hoisted(() => ({ browser: 0, browserGone: 0, terminal: 0, terminalGone: 0 }))
vi.mock('../chat/ChatView', () => ({
  ChatView: ({ id, resting }: { id: string; resting?: boolean }) => (
    <p className="stub-chat" data-chat={id} data-resting={String(resting)} />
  ),
}))
vi.mock('../panel/Browser', async () => {
  const { useEffect, useState } = await import('react')
  return {
    BrowserPane: (props: { active: boolean }) => {
      useState(() => ++made.browser)
      useEffect(
        () => () => {
          made.browserGone += 1
        },
        [],
      )
      return (
        <div
          className="stub-browser"
          data-active={String(props.active)}
          data-props={Object.keys(props).sort().join(',')}
        />
      )
    },
  }
})
vi.mock('../panel/Terminal', async () => {
  const { useEffect, useState } = await import('react')
  return {
    TerminalPane: (props: { active: boolean }) => {
      useState(() => ++made.terminal)
      useEffect(
        () => () => {
          made.terminalGone += 1
        },
        [],
      )
      return (
        <div
          className="stub-terminal"
          data-active={String(props.active)}
          data-props={Object.keys(props).sort().join(',')}
        />
      )
    },
  }
})
vi.mock('../Composer', () => ({ Composer: nothing }))
vi.mock('../ChatList', () => ({ ChatList: nothing }))
vi.mock('../AgentsCard', () => ({ AgentsCard: nothing }))
vi.mock('../features/upgrade/NewLook', () => ({ NewLook: nothing }))
vi.mock('../Welcome', () => ({ Welcome: nothing }))
vi.mock('../ModuleNav', () => ({ ModuleNav: nothing }))
vi.mock('../Settings', () => ({ Settings: nothing }))
vi.mock('../Palette', () => ({ Palette: nothing }))
vi.mock('../features/sidebar/ConnectionLine', () => ({ ConnectionLine: nothing }))
vi.mock('../ZoomPill', () => ({ ZoomPill: nothing }))
vi.mock('../ImagePeek', () => ({ ImagePeek: nothing }))
vi.mock('../ProfileMenu', () => ({ ProfileMenu: nothing }))
vi.mock('../features/sidebar/UpdateRow', () => ({ UpdateRow: nothing }))
vi.mock('../WindowControls', () => ({ WindowControls: nothing }))
vi.mock('../Tip', () => ({ Tip: nothing }))

const { NewDesign } = await import('./NewDesign')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  Object.assign(made, { browser: 0, browserGone: 0, terminal: 0, terminalGone: 0 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const MAC = /Mac/.test(navigator.platform)
const toTab = (n: number) =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: String(n),
        code: `Digit${n}`,
        ctrlKey: !MAC,
        metaKey: MAC,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
const resting = (chat: string) =>
  host.querySelector<HTMLElement>(`.stub-chat[data-chat="${chat}"]`)?.dataset['resting']
const one = (selector: string) => {
  const all = host.querySelectorAll<HTMLElement>(selector)
  expect(all).toHaveLength(1)
  return all[0]!
}

describe('tabs further back than the one just left', () => {
  it('rest only when they hold a chat: Browser and Terminal tabs stay as they were', async () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({
        tabs: [
          { page: 'chat:a' },
          { page: 'browser', state: { url: 'https://example.com/' } },
          { page: 'terminal' },
          { page: 'chat:b' },
          { page: 'chat:c' },
        ],
        on: 0,
      }),
    )
    await act(async () => root.render(<NewDesign />))
    for (const n of [2, 3, 4, 5, 1]) await toTab(n)

    // In front: chat a; just left: chat c; further back: chat b, the Terminal, the Browser.
    expect(resting('a')).toBe('false')
    expect(resting('c')).toBe('false')
    expect(resting('b')).toBe('true')
    // The Browser and the Terminal are further back, still mounted once each, and are never
    // told to rest (their panes take no such flag).
    expect(one('.stub-browser').dataset['active']).toBe('false')
    expect(one('.stub-terminal').dataset['active']).toBe('false')
    expect(one('.stub-browser').dataset['props']).not.toContain('resting')
    expect(one('.stub-terminal').dataset['props']).not.toContain('resting')

    // Round the strip again: each comes back as the same pane, nothing made again or gone.
    for (const n of [2, 4, 3, 5, 1, 2, 3]) await toTab(n)
    expect(one('.stub-terminal').dataset['active']).toBe('true')
    expect(made).toEqual({ browser: 1, browserGone: 0, terminal: 1, terminalGone: 0 })
    // Chat b, left with a Browser and a Terminal tab between, rests.
    expect(resting('b')).toBe('true')
  })
})
