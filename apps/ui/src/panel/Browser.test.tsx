// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askPanel, usePanelAsks } from '../features/links/open'
import { BrowserPane } from './Browser'

// The desktop app's window: the Browser shows its page in a <webview>.
vi.mock('../host', () => ({
  host: { available: true, engine: true, send: () => undefined, on: () => () => undefined },
  listPorts: async () => [],
}))
vi.mock('../chat/store', () => ({ useCurrentChat: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
// The panel's Tool button and empty state, without the rest of the panel module (which starts
// the window's demo engine and leaves its timers running after the test).
vi.mock('./parts', () => ({
  Tool: ({
    label,
    onClick,
    disabled,
    children,
  }: {
    label: string
    onClick: () => void
    disabled?: boolean
    children: ReactNode
  }) => (
    <button aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  Empty: ({ title }: { title: string }) => <p>{title}</p>,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type FakeView = HTMLElement & {
  loadURL: ReturnType<typeof vi.fn>
  reload: ReturnType<typeof vi.fn>
  /** The page calls window.close(): Electron tells the view, then destroys the page. */
  closeItself(): void
}

/**
 * Electron's <webview>, as far as the Browser uses it. Each new view gets a new page (guest);
 * once that page has closed itself, every call on the view fails as Electron's does.
 */
let nextGuest = 7
const made = new WeakSet<Element>()
function fakeView(el: Element): FakeView {
  const view = el as FakeView
  if (made.has(el)) return view
  made.add(el)
  const id = nextGuest++
  let alive = true
  const call =
    <T,>(value: T) =>
    () => {
      if (!alive) throw new Error(`Invalid guestInstanceId: ${id}`)
      return value
    }
  Object.assign(view, {
    getWebContentsId: call(id),
    getZoomFactor: call(1),
    canGoBack: call(false),
    canGoForward: call(false),
    loadURL: vi.fn(async () => call(undefined)()),
    reload: vi.fn(call(undefined)),
    stop: vi.fn(call(undefined)),
    closeItself: () => {
      view.dispatchEvent(new Event('close'))
      alive = false
      view.dispatchEvent(new Event('destroyed'))
    },
  })
  return view
}

let root: Root
let host: HTMLElement

beforeEach(() => {
  nextGuest = 7
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const view = () => {
  const el = host.querySelector('webview')
  return el ? fakeView(el) : null
}
const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!

/** The right panel's part that lets a chat's link ask for the Browser (it is already up). */
function PanelOpener() {
  usePanelAsks(() => undefined)
  return null
}

/** Types an address in the Browser's field and presses Enter. */
async function openAddress(address: string) {
  await act(async () => {
    const input = field()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, address)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

/** Opens a page and lets its view say it is ready, as a loaded page does. */
async function openPage(address: string) {
  await openAddress(address)
  const el = view()!
  await act(async () => el.dispatchEvent(new Event('dom-ready')))
  return el
}

describe('a page in the Browser that closes itself', () => {
  it('leaves the tab on its start page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const closing = await openPage('http://127.0.0.1:4703/popup-signin')
    expect(closing.getAttribute('src')).toBe('http://127.0.0.1:4703/popup-signin')

    await act(async () => closing.closeItself())

    // The start page, as Close page leaves it: no view, an empty address, nothing to reload.
    expect(view()).toBeNull()
    expect(host.textContent).toContain('Open a page')
    expect(field().value).toBe('')
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')!.disabled).toBe(
      true,
    )
  })

  it('opens the next typed address in a new view, which reloads', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const closing = await openPage('http://127.0.0.1:4703/popup-signin')

    await act(async () => closing.closeItself())
    const next = await openPage('http://127.0.0.1:4703/page')

    expect(next).not.toBe(closing)
    expect(next.getAttribute('src')).toBe('http://127.0.0.1:4703/page')
    expect(field().value).toBe('127.0.0.1:4703/page')
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')!.click(),
    )
    expect(next.reload).toHaveBeenCalledTimes(1)
    // Nothing more was asked of the page that is gone.
    expect(closing.loadURL).not.toHaveBeenCalled()
    expect(closing.reload).not.toHaveBeenCalled()
  })

  it('opens a link clicked in a chat in a new view', async () => {
    await act(async () =>
      root.render(
        <>
          <PanelOpener />
          <BrowserPane active />
        </>,
      ),
    )
    const closing = await openPage('http://127.0.0.1:4703/popup-signin')

    await act(async () => closing.closeItself())
    await act(async () => void askPanel({ tool: 'browser', url: 'http://127.0.0.1:4703/notes' }))

    const next = view()!
    expect(next).not.toBe(closing)
    expect(next.getAttribute('src')).toBe('http://127.0.0.1:4703/notes')
    expect(closing.loadURL).not.toHaveBeenCalled()
  })

  it('still loads a typed address in the same view while its page is open', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const open = await openPage('http://127.0.0.1:4703/page')
    await openAddress('http://127.0.0.1:4703/notes')
    expect(view()).toBe(open)
    expect(open.loadURL).toHaveBeenCalledWith('http://127.0.0.1:4703/notes')
  })
})
