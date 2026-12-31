// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnBrowserState } from '@yolren/contracts'
import { OwnBrowser } from './OwnBrowser'

const own = vi.hoisted(() => ({
  state: { ways: [] } as OwnBrowserState,
  set: vi.fn(),
  open: vi.fn(),
  copy: vi.fn(async () => undefined),
}))
vi.mock('../features/ownbrowser/store', () => ({
  useOwnBrowser: () => own.state,
  setOwnBrowser: own.set,
}))
vi.mock('../chat/store', () => ({ openLink: own.open }))
vi.mock('../clipboard', () => ({ copyText: own.copy }))
vi.mock('./parts', () => ({ Heading: ({ title }: { title: string }) => <h2>{title}</h2> }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  vi.clearAllMocks()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (state: OwnBrowserState) => {
  own.state = state
  act(() => root.render(<OwnBrowser />))
}
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((one) => one.textContent === text)

describe('Settings › Browser › Your own browser', () => {
  it('stays out where there is none to connect, and leaves out one it has no words for', () => {
    draw({ ways: [] })
    expect(host.textContent).toBe('')
    draw({ ways: [{ id: 'later', on: false, state: 'off' }] })
    expect(host.textContent).toBe('')
  })

  it('gives each its maker’s own mark', () => {
    draw({
      ways: ['chrome', 'playwright', 'browse', 'aside'].map((id) => ({
        id,
        on: false,
        state: 'off',
      })),
    })
    const marks = [...host.querySelectorAll('.yl-set__icon .yl-logo')]
    expect(marks.map((one) => one.getAttribute('data-tone'))).toEqual([
      'brand',
      'brand',
      'opencode',
      'ink',
    ])
    expect(host.querySelector('.yl-set__icon svg')).toBeNull()
  })

  it('connects one, says what agents see then, and disconnects it', () => {
    draw({ ways: [{ id: 'chrome', on: false, state: 'off' }] })
    expect(host.textContent).toContain('with your sign-ins')
    act(() => button('Connect')!.click())
    expect(own.set).toHaveBeenCalledWith('chrome', true)

    draw({ ways: [{ id: 'chrome', on: true, state: 'connected' }] })
    expect(host.textContent).toContain('Agents see what you’re signed in to')
    act(() => button('Disconnect')!.click())
    expect(own.set).toHaveBeenLastCalledWith('chrome', false)
  })

  it('names the one thing left to do in the browser, and opens its page', () => {
    draw({ ways: [{ id: 'playwright', on: true, state: 'needs', needs: 'extension' }] })
    expect(host.textContent).toContain('Not installed')
    act(() => button('Get the extension')!.click())
    expect(own.open).toHaveBeenCalledWith(
      'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm',
    )
  })

  it('copies the address no program can open for you', async () => {
    draw({ ways: [{ id: 'chrome', on: true, state: 'needs', needs: 'permission' }] })
    await act(async () => button('Copy address')!.click())
    expect(own.copy).toHaveBeenCalledWith('chrome://inspect/#remote-debugging')
    expect(button('Copied')).toBeDefined()
  })

  it('says why one failed and tries it again', () => {
    draw({ ways: [{ id: 'aside', on: true, state: 'failed', error: 'Sign in first' }] })
    expect(host.textContent).toContain('Sign in first')
    act(() => button('Try again')!.click())
    expect(own.set).toHaveBeenCalledWith('aside', true)
  })
})
