// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostMessage } from '@yolren/contracts'

const wire = vi.hoisted(() => ({
  sent: [] as { type: string }[],
  listeners: new Set<(message: HostMessage) => void>(),
}))
vi.mock('./host', () => ({
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: { type: string }) => wire.sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      wire.listeners.add(listener)
      return () => wire.listeners.delete(listener)
    },
  },
  request: () => new Promise(() => {}),
}))

vi.mock('./running', () => ({ drawRunning: () => () => {} }))

const { GitHubSignIn } = await import('./GitHubSignIn')
const { cancelGitHubSignIn } = await import('./connect')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
const mount = () => act(() => root.render(<GitHubSignIn look="row" />))
const hear = (message: HostMessage) =>
  act(() => [...wire.listeners].forEach((listener) => listener(message)))
const button = (text: string) =>
  [...page.querySelectorAll('button')].find((one) => one.textContent?.includes(text))
const types = () => wire.sent.map((message) => message.type)

beforeEach(() => {
  wire.sent.length = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
  act(() => cancelGitHubSignIn())
})

describe('GitHub sign-in', () => {
  it('goes on when the page that started it goes, and shows its code again on return', () => {
    mount()
    act(() => button('Sign in with GitHub')!.click())
    expect(types()).toEqual(['github.signin'])
    hear({
      type: 'github.signin',
      step: 'code',
      code: 'B7C2-9QXM',
      url: 'https://github.com/login/device',
    })
    expect(page.textContent).toContain('Type this code on GitHub')

    // Leaving Settings unmounts the page: the sign-in is not cancelled.
    act(() => root.unmount())
    expect(types()).toEqual(['github.signin'])

    root = createRoot(page)
    mount()
    expect(page.querySelector('[aria-label="Code B7C2-9QXM"]')).not.toBeNull()

    // Cancel still cancels it.
    act(() => button('Cancel')!.click())
    expect(types()).toEqual(['github.signin', 'github.cancel'])
    expect(button('Sign in with GitHub')).toBeDefined()
  })
})
