// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askPanel, usePanelAsks } from '../features/links/open'
import type { BrowserTabState } from '../pageKinds'
import { onTabAsk, type TabAsk } from '../tabAsk'
import { SESSION_PARTITION } from './AgentBrowser'
import { BrowserPane } from './Browser'

// The desktop app's window: the Browser shows its page in a <webview>.
vi.mock('../host', () => ({
  host: { available: true, engine: true, send: () => undefined, on: () => () => undefined },
  listPorts: async () => [],
}))
vi.mock('../chat/store', () => ({ useCurrentChat: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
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
// Whether the agent's commands could run in this Browser: they run only where it is active.
const agent = vi.hoisted(() => ({
  active: [] as boolean[],
  open: null as ((url: string, session: 'user' | 'agent') => void) | null,
}))
vi.mock('./AgentBrowser', async (original) => ({
  ...(await original<typeof import('./AgentBrowser')>()),
  useAgentBrowser: (pane: {
    active: boolean
    open: (url: string, session: 'user' | 'agent') => void
  }) => {
    agent.active.push(pane.active)
    agent.open = pane.open
    return { use: null, stop: () => {} }
  },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let stopAsks: (() => void) | null = null

beforeEach(() => {
  agent.active = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  stopAsks?.()
  stopAsks = null
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

type View = HTMLElement & { getWebContentsId(): number }
const view = () => {
  const el = host.querySelector('webview') as View | null
  if (el && !('getWebContentsId' in el))
    Object.assign(el, {
      getWebContentsId: () => 9,
      getZoomFactor: () => 1,
      canGoBack: () => false,
      canGoForward: () => false,
      loadURL: vi.fn(async () => undefined),
    })
  return el
}
const field = () => host.querySelector<HTMLInputElement>('input.yl-address__field')!
const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const fire = (name: string, extra: Record<string, unknown>) =>
  act(async () => {
    view()!.dispatchEvent(Object.assign(new Event(name), extra))
  })

function PanelOpener() {
  usePanelAsks(() => undefined)
  return null
}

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

function tabOf(start: BrowserTabState) {
  const told: BrowserTabState[] = []
  return { tab: { start, onPage: (page: BrowserTabState) => void told.push(page) }, told }
}

describe('a Browser in a top tab', () => {
  it('starts on its start page with no page saved', async () => {
    const { tab, told } = tabOf({})
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()).toBeNull()
    expect(host.textContent).toContain('Open a page')
    expect(told.at(-1)).toEqual({})
  })

  it('opens the page it had, in the session it had, after a restart', async () => {
    const { tab } = tabOf({ url: 'http://127.0.0.1:4941/a', session: 'user', title: 'A' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()!.getAttribute('src')).toBe('http://127.0.0.1:4941/a')
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    expect(field().value).toBe('127.0.0.1:4941/a')
  })

  it('keeps an agent’s page the agent’s: its session, and the word Agent', async () => {
    const { tab } = tabOf({ url: 'http://127.0.0.1:4941/b', session: 'agent' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    expect(host.querySelector('.yl-address__session')?.textContent).toBe('Agent')
  })

  it('tells the tab its address, title and icon as the page goes', async () => {
    const { tab, told } = tabOf({})
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await openAddress('http://127.0.0.1:4941/one')
    expect(told.at(-1)).toEqual({ url: 'http://127.0.0.1:4941/one', session: 'user' })
    await fire('page-title-updated', { title: 'One' })
    await fire('page-favicon-updated', { favicons: ['http://127.0.0.1:4941/favicon.ico'] })
    expect(told.at(-1)).toEqual({
      url: 'http://127.0.0.1:4941/one',
      session: 'user',
      title: 'One',
      icon: 'http://127.0.0.1:4941/favicon.ico',
    })
    // Another document: its own title and icon follow; until then the address stands.
    await fire('did-navigate', { url: 'http://127.0.0.1:4941/two', isMainFrame: true })
    expect(told.at(-1)).toEqual({ url: 'http://127.0.0.1:4941/two', session: 'user' })
    // Close page: the tab is back on its start page and saves no address.
    await act(async () => button('Close page')!.click())
    expect(told.at(-1)).toEqual({})
  })

  it('never runs an agent’s commands, which stay the panel Browser’s', async () => {
    const { tab } = tabOf({})
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(agent.active.length).toBeGreaterThan(0)
    expect(agent.active.every((active) => active === false)).toBe(true)
  })

  it('leaves a chat’s link to the panel’s Browser', async () => {
    const { tab } = tabOf({})
    await act(async () =>
      root.render(
        <>
          <PanelOpener />
          <BrowserPane active tab={tab} />
        </>,
      ),
    )
    await act(async () => void askPanel({ tool: 'browser', url: 'http://127.0.0.1:4941/link' }))
    expect(view()).toBeNull()
  })

  it('offers no Open in a tab: it is a tab already', async () => {
    stopAsks = onTabAsk(() => {})
    const { tab } = tabOf({ url: 'http://127.0.0.1:4941/a', session: 'user' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(button('Open in a tab')).toBeNull()
  })
})

describe('a Browser tab that was in front when the app started', () => {
  const waiting = (start: BrowserTabState) => {
    const { tab, told } = tabOf(start)
    return { tab: { ...tab, wait: true }, told }
  }

  it('shows its address and loads nothing, and keeps what the tab saved', async () => {
    const { tab, told } = waiting({ url: 'http://127.0.0.1:4941/a', session: 'user', title: 'A' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()).toBeNull()
    expect(field().value).toBe('127.0.0.1:4941/a')
    expect(told).toEqual([])
  })

  it('loads its page on Enter in the address, in the session it was saved in', async () => {
    const { tab, told } = waiting({ url: 'http://127.0.0.1:4941/b', session: 'agent' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => {
      field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(view()!.getAttribute('src')).toBe('http://127.0.0.1:4941/b')
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    expect(told.at(-1)).toEqual({ url: 'http://127.0.0.1:4941/b', session: 'agent' })
  })

  it('loads another address typed over its own in the user’s session', async () => {
    const { tab } = waiting({ url: 'http://127.0.0.1:4941/b', session: 'agent' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await openAddress('http://127.0.0.1:4941/typed')
    expect(view()!.getAttribute('src')).toBe('http://127.0.0.1:4941/typed')
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
  })

  it('loads its page on Reload', async () => {
    const { tab } = waiting({ url: 'http://127.0.0.1:4941/c', session: 'user' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(button('Reload')!.disabled).toBe(false)
    await act(async () => button('Reload')!.click())
    expect(view()!.getAttribute('src')).toBe('http://127.0.0.1:4941/c')
  })

  it('loads its page when the user brings the tab to the front again', async () => {
    const { tab } = waiting({ url: 'http://127.0.0.1:4941/d', session: 'user' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => root.render(<BrowserPane active={false} tab={tab} />))
    expect(view()).toBeNull()
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()!.getAttribute('src')).toBe('http://127.0.0.1:4941/d')
  })

  it('has nothing to wait for on its start page', async () => {
    const { tab, told } = waiting({})
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()).toBeNull()
    expect(button('Reload')!.disabled).toBe(true)
    expect(told.at(-1)).toEqual({})
  })
})

describe('Open in a tab on the panel’s Browser', () => {
  const asked: TabAsk[] = []
  beforeEach(() => {
    asked.length = 0
    stopAsks = onTabAsk((ask) => void asked.push(ask))
  })

  it('moves the page up to a tab of its own and leaves the pane on its start page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openAddress('http://127.0.0.1:4941/moving')
    await fire('page-title-updated', { title: 'Moving' })
    await act(async () => button('Open in a tab')!.click())
    expect(asked).toEqual([
      {
        page: 'browser',
        state: { url: 'http://127.0.0.1:4941/moving', session: 'user', title: 'Moving' },
      },
    ])
    // Shown once: the pane no longer holds it.
    expect(view()).toBeNull()
    expect(host.textContent).toContain('Open a page')
  })

  it('keeps an agent’s page in the agent’s session when it moves', async () => {
    await act(async () => root.render(<BrowserPane active />))
    // The agent opens a page (its own session), then the user moves it up.
    await act(async () => agent.open!('http://127.0.0.1:4941/agent', 'agent'))
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    await act(async () => button('Open in a tab')!.click())
    expect(asked).toEqual([
      { page: 'browser', state: { url: 'http://127.0.0.1:4941/agent', session: 'agent' } },
    ])
  })

  it('is not offered on the start page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const span = button('Open in a tab')?.parentElement
    expect(span?.hasAttribute('data-shown')).toBe(false)
    expect(span?.hasAttribute('inert')).toBe(true)
  })
})
