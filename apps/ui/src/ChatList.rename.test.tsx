// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The designer's demo chats (a plain browser, no host): example chats to rename.
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: true, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))

const { ChatList } = await import('./ChatList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

let root: Root
let host: HTMLElement
beforeEach(async () => {
  localStorage.clear()
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize: 'list', sort: 'updated', collapsed: [], more: [] }),
  )
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render(
      <ChatList selected={null} onSelect={() => {}} onNewChat={() => {}} onGone={() => {}} />,
    ),
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const first = () => host.querySelector<HTMLElement>('.yl-crow')!
const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Chat name"]')
const press = (target: Element, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })

describe('renaming a chat', () => {
  // An input method's Enter takes the word it shows; it used to end the rename there.
  it('goes on while an input method is still putting a word together', async () => {
    await press(first().querySelector('button')!, { key: 'F2' })
    const input = field()!
    input.value = 'にほん'
    await press(input, { key: 'Enter', isComposing: true })
    expect(field()).toBe(input)
    await press(input, { key: 'Escape', isComposing: true })
    expect(field()).toBe(input)
    input.value = '日本'
    await press(input, { key: 'Enter' })
    expect(field()).toBeNull()
    expect(host.textContent).toContain('日本')
    expect(host.textContent).not.toContain('にほん')
  })
})
