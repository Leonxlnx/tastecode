// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubStatus, HostMessage } from '@yolren/contracts'

const wire = vi.hoisted(() => ({
  sent: [] as { type: string; id?: string }[],
  listeners: new Set<(message: HostMessage) => void>(),
}))
vi.mock('../host', () => ({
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
  request: (make: (id: string) => { type: string; id?: string }, type: string) =>
    new Promise((resolve) => {
      const asked = make(`r${wire.sent.length}`)
      const listener = (message: HostMessage) => {
        if (message.type !== type || !('id' in message) || message.id !== asked.id) return
        wire.listeners.delete(listener)
        resolve(message)
      }
      wire.listeners.add(listener)
      wire.sent.push(asked)
    }),
  shellName: () => 'Explorer',
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
const hear = (message: HostMessage) =>
  act(async () => [...wire.listeners].forEach((listener) => listener(message)))
const answer = (status: GitHubStatus) => hear({ type: 'github.status', ...status })
const reads = () => wire.sent.filter((message) => message.type === 'github.status').length
const button = (name: string) =>
  [...page.querySelectorAll<HTMLButtonElement>('button')].find(
    (one) => one.getAttribute('aria-label') === name || one.textContent === name,
  )
const rows = () => [...page.querySelectorAll('.yl-set__card')][0]!.querySelectorAll('[data-big]')
const text = () => page.querySelector('.yl-set__sheet')!.textContent
const two: GitHubStatus = {
  state: 'ok',
  accounts: [
    { login: 'one', active: true, ok: true },
    { login: 'two', active: false, ok: true },
  ],
  name: 'One',
}

const open = async () => {
  const { GitHub } = await import('./GitHub')
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  await act(async () => root.render(<GitHub />))
}
const close = () => {
  act(() => root.unmount())
  page.remove()
}

beforeEach(() => {
  // What was known stays for the life of the window: each test is a new one.
  vi.resetModules()
  wire.sent.length = 0
  wire.listeners.clear()
})
afterEach(() => {
  close()
  vi.useRealTimers()
})

describe('Settings › GitHub', () => {
  it('looks for the accounts in the place the first of them takes', async () => {
    await open()
    expect(rows()).toHaveLength(1)
    expect(text()).toContain('Looking for your accounts')
    expect(page.querySelector('.f-gh-under .yl-run')).not.toBeNull()
    expect(button('Check again')!.hasAttribute('data-spinning')).toBe(true)
    await answer({ ...two, accounts: [two.accounts[0]!] })
    expect(rows()).toHaveLength(1)
    expect(text()).toContain('one')
    expect(button('Check again')!.hasAttribute('data-spinning')).toBe(false)
  })

  it('keeps what is known while it reads again, and when it is opened again', async () => {
    await open()
    await answer(two)
    act(() => button('Check again')!.click())
    expect(reads()).toBe(2)
    expect(text()).toContain('one')
    expect(text()).not.toContain('Looking')
    expect(button('Check again')!.hasAttribute('data-spinning')).toBe(true)
    await answer(two)
    close()
    await open()
    expect(text()).toContain('one')
    expect(text()).not.toContain('Looking')
  })

  it('says a switch in its own row until the page can show it, and swaps no rows', async () => {
    await open()
    await answer(two)
    await act(async () => button('Use two')!.click())
    expect(text()).toContain('Switching')
    const sent = wire.sent.find((message) => message.type === 'github.switch')!
    await hear({ type: 'github.done', id: sent.id!, ok: true })
    // Switched, but the tool has not said yet who it is now.
    expect(text()).toContain('Switching')
    expect(page.querySelector('.yl-set__tag')?.closest('[data-big]')?.textContent).toContain('one')
    // It names the one in use first; the rows stay where they were.
    await answer({
      state: 'ok',
      accounts: [
        { login: 'two', active: true, ok: true },
        { login: 'one', active: false, ok: true },
      ],
    })
    expect(text()).not.toContain('Switching')
    expect([...page.querySelectorAll('.yl-set__name')].map((one) => one.textContent)).toEqual([
      'one',
      'two',
    ])
    expect(page.querySelector('.yl-set__tag')?.closest('[data-big]')?.textContent).toContain('two')
  })

  it('lets one whose sign-in expired sign in again from its own row', async () => {
    await open()
    await answer({
      state: 'ok',
      accounts: [
        { login: 'one', active: true, ok: true },
        { login: 'old', active: false, ok: false },
      ],
    })
    expect(button('Sign in to one again')).toBeUndefined()
    const again = button('Sign in to old again')!
    const before = wire.sent.length
    await act(async () => again.click())
    expect(wire.sent.slice(before).map((message) => message.type)).toEqual(['github.signin'])
    await hear({ type: 'github.signin', step: 'starting' })
    expect(again.disabled).toBe(true)
  })

  it('says why a switch failed and leaves the accounts as they are', async () => {
    await open()
    await answer(two)
    await act(async () => button('Use two')!.click())
    const sent = wire.sent.find((message) => message.type === 'github.switch')!
    await hear({ type: 'github.done', id: sent.id!, ok: false, error: 'No such account.' })
    expect(page.querySelector('[role="alert"]')?.textContent).toBe('No such account.')
    expect(button('Use two')!.disabled).toBe(false)
  })

  it('says that no answer came, and takes one that comes late after all', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await open()
    const { LATE_MS, SLOW_MS } = await import('./github-status')
    await act(async () => vi.advanceTimersByTime(SLOW_MS))
    expect(text()).toContain('Still waiting for GitHub')
    await act(async () => vi.advanceTimersByTime(LATE_MS))
    expect(text()).toContain('GitHub couldn’t be read')
    expect(text()).toContain('GitHub didn’t answer.')
    expect(button('Check again')).not.toBeUndefined()
    await answer(two)
    expect(text()).toContain('one')
  })

  it('keeps the accounts when a later read fails, and says that they are from before', async () => {
    await open()
    await answer(two)
    act(() => button('Check again')!.click())
    await answer({ state: 'failed', accounts: [], error: 'connection refused' })
    expect(text()).toContain('one')
    expect(page.querySelector('[role="alert"]')?.textContent).toBe(
      'connection refused. What stands here is from before.',
    )
  })

  it('says after a sign-in that the account is being read', async () => {
    await open()
    await answer({ state: 'signed-out', accounts: [] })
    expect(text()).toContain('Not signed in yet')
    act(() => button('Sign in with GitHub')!.click())
    await hear({ type: 'github.signin', step: 'done' })
    expect(text()).toContain('Reading your account')
    await answer(two)
    expect(text()).toContain('one')
    expect(text()).not.toContain('Reading your account')
  })
})
