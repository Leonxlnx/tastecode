// @vitest-environment happy-dom
import { act, type MouseEvent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askPanel, usePanelAsks } from '../features/links/open'
import type { BrowserTabState } from '../pageKinds'
import { onTabAsk, type TabAsk } from '../tabAsk'
import { SESSION_PARTITION } from './AgentBrowser'
import { BrowserPane, FLOOD_FORGET_MS } from './Browser'

// The desktop app's window: the Browser shows its page in a <webview>.
vi.mock('../host', () => ({
  host: { available: true, engine: true, send: () => undefined, on: () => () => undefined },
  listPorts: async () => [],
}))
vi.mock('../chat/store', () => ({ useCurrentChat: () => null, useChatTakesImages: () => true }))
// The menu is a dialog of the app's page, which these tests don't draw.
vi.mock('../ChoiceMenu', () => ({
  ChoiceMenu: ({
    open,
    choices,
    onPick,
  }: {
    open: boolean
    choices: { id: string; label: string; detail?: string }[]
    onPick: (id: string) => void
  }) =>
    open
      ? choices.map((one) => (
          <button key={one.id} aria-label={one.label} onClick={() => onPick(one.id)}>
            {one.detail}
          </button>
        ))
      : null,
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./parts', () => ({
  Tool: ({
    label,
    onClick,
    disabled,
    children,
  }: {
    label: string
    onClick: (e: MouseEvent) => void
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
/** Something of the bar's menu. */
const choose = async (label: string) => {
  await act(async () => button('More')!.click())
  await act(async () => button(label)!.click())
}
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

  it('has the page’s white paper only once there is a page to show, and then for good', async () => {
    const { tab } = tabOf({ url: 'http://127.0.0.1:4941/a', session: 'user' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()!.hasAttribute('data-painted')).toBe(false)
    await fire('dom-ready', {})
    expect(view()!.hasAttribute('data-painted')).toBe(true)
    await fire('did-start-loading', {})
    await fire('did-navigate', { url: 'http://127.0.0.1:4941/two', isMainFrame: true })
    expect(view()!.hasAttribute('data-painted')).toBe(true)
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

  it('keeps its address when the window goes away and takes the page with it', async () => {
    const { tab, told } = tabOf({ url: 'http://127.0.0.1:4941/a', session: 'user' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await fire('dom-ready', {})
    await act(async () => void window.dispatchEvent(new Event('pagehide')))
    await fire('destroyed', {})
    expect(told.at(-1)).toEqual({ url: 'http://127.0.0.1:4941/a', session: 'user' })
    expect(view()).not.toBeNull()
    await act(async () => void window.dispatchEvent(new Event('pageshow')))
    // While the window stays, a page that is destroyed is gone: the tab is back on its start page.
    await fire('destroyed', {})
    expect(told.at(-1)).toEqual({})
  })

  it('offers no Open in a tab: it is a tab already', async () => {
    stopAsks = onTabAsk(() => {})
    const { tab } = tabOf({ url: 'http://127.0.0.1:4941/a', session: 'user' })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => button('More')!.click())
    expect(button('Open in your browser')).not.toBeNull()
    expect(button('Open in a tab')).toBeNull()
  })
})

describe('a Browser tab whose page flooded its console', () => {
  const states = new Set<(guestId: number, state: string) => void>()
  beforeEach(() => {
    states.clear()
    ;(globalThis as { harness?: unknown }).harness = {
      onBrowserPageState: (listener: (guestId: number, state: string) => void) => {
        states.add(listener)
        return () => states.delete(listener)
      },
      restartBrowserPage: vi.fn(async () => true),
    }
  })
  afterEach(() => {
    vi.useRealTimers()
    delete (globalThis as { harness?: unknown }).harness
  })
  // The shell's word for a page, by its webContents id (the test view's is 9).
  const shellSays = (guestId: number, state: string) =>
    act(async () => {
      for (const listener of states) listener(guestId, state)
    })
  const A = 'http://127.0.0.1:4941/flood'

  it('is remembered with its address the moment the shell says it floods, also before its DOM is ready', async () => {
    const { tab, told } = tabOf({})
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await openAddress(A)
    await fire('did-attach', {})
    // Another page's flood is not this one's.
    await shellSays(5, 'flooded')
    expect(told.at(-1)).toEqual({ url: A, session: 'user' })
    await shellSays(9, 'flooded')
    expect(told.at(-1)).toEqual({ url: A, session: 'user', flooded: A })
  })

  it('comes back without loading: its address over the start page, and nothing else said', async () => {
    const { tab, told } = tabOf({ url: A, session: 'user', title: 'QA flood', flooded: A })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()).toBeNull()
    expect(field().value).toBe('127.0.0.1:4941/flood')
    expect(host.textContent).toContain('Open a page')
    // It says why it waits and how to load it.
    expect(host.textContent).toContain('froze the window last time')
    expect(button('Reload')!.disabled).toBe(false)
    // The tab keeps what it saved, the flood included.
    expect(told).toEqual([])
  })

  it('loads on Enter in the address, in the session it was saved in, and stays remembered', async () => {
    const { tab, told } = tabOf({ url: A, session: 'agent', flooded: A })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => {
      field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(view()!.getAttribute('src')).toBe(A)
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    expect(told.at(-1)).toEqual({ url: A, session: 'agent', flooded: A })
  })

  it('loads on Reload', async () => {
    const { tab } = tabOf({ url: A, session: 'user', flooded: A })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => button('Reload')!.click())
    expect(view()!.getAttribute('src')).toBe(A)
  })

  it('does not load when the user leaves the tab and comes back to it', async () => {
    const { tab } = tabOf({ url: A, session: 'user', flooded: A })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => root.render(<BrowserPane active={false} tab={tab} />))
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    expect(view()).toBeNull()
  })

  it('is forgotten when the tab opens another address', async () => {
    const { tab, told } = tabOf({ url: A, session: 'user', flooded: A })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await openAddress('http://127.0.0.1:4941/page')
    expect(told.at(-1)).toEqual({ url: 'http://127.0.0.1:4941/page', session: 'user' })
    // Also when the page itself goes to another document.
    const second = tabOf({ url: A, session: 'user', flooded: A })
    await act(async () => root.render(<BrowserPane key="2" active tab={second.tab} />))
    await act(async () => button('Reload')!.click())
    await fire('did-navigate', { url: 'http://127.0.0.1:4941/next', isMainFrame: true })
    expect(second.told.at(-1)).toEqual({ url: 'http://127.0.0.1:4941/next', session: 'user' })
  })

  it('is forgotten once the page, loaded again, runs FLOOD_FORGET_MS without flooding', async () => {
    vi.useFakeTimers()
    const { tab, told } = tabOf({ url: A, session: 'user', flooded: A })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => button('Reload')!.click())
    await fire('did-attach', {})
    await fire('did-navigate', { url: A, isMainFrame: true })
    await act(async () => void vi.advanceTimersByTime(FLOOD_FORGET_MS - 1000))
    expect(told.at(-1)).toEqual({ url: A, session: 'user', flooded: A })
    await act(async () => void vi.advanceTimersByTime(1000))
    expect(told.at(-1)).toEqual({ url: A, session: 'user' })
  })

  it('stays remembered while the document that flooded is up, however long the shell is silent', async () => {
    vi.useFakeTimers()
    const { tab, told } = tabOf({})
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await openAddress(A)
    await fire('did-attach', {})
    await fire('did-navigate', { url: A, isMainFrame: true })
    await shellSays(9, 'flooded')
    await act(async () => void vi.advanceTimersByTime(FLOOD_FORGET_MS * 3))
    expect(told.at(-1)).toEqual({ url: A, session: 'user', flooded: A })
    // Loaded again and calm: forgotten after FLOOD_FORGET_MS; flooding again: remembered again.
    await fire('did-navigate', { url: A, isMainFrame: true })
    await act(async () => void vi.advanceTimersByTime(FLOOD_FORGET_MS))
    expect(told.at(-1)).toEqual({ url: A, session: 'user' })
    await shellSays(9, 'flooded')
    expect(told.at(-1)).toEqual({ url: A, session: 'user', flooded: A })
  })

  it('stays remembered while the page the shell ended is on screen', async () => {
    vi.useFakeTimers()
    const { tab, told } = tabOf({ url: A, session: 'user', flooded: A })
    await act(async () => root.render(<BrowserPane active tab={tab} />))
    await act(async () => button('Reload')!.click())
    await fire('did-attach', {})
    await shellSays(9, 'flooded')
    await fire('render-process-gone', { details: { reason: 'crashed' } })
    await act(async () => void vi.advanceTimersByTime(FLOOD_FORGET_MS * 3))
    expect(host.textContent).toContain('This page crashed')
    expect(told.at(-1)).toEqual({ url: A, session: 'user', flooded: A })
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
    await choose('Open in a tab')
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
    await choose('Open in a tab')
    expect(asked).toEqual([
      { page: 'browser', state: { url: 'http://127.0.0.1:4941/agent', session: 'agent' } },
    ])
  })

  it('is not offered on the start page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const span = button('More')!.parentElement!
    expect(span.hasAttribute('data-shown')).toBe(false)
    expect(span.hasAttribute('inert')).toBe(true)
  })

  it('is not offered for a file of the chat’s folder, whose address only this view can show', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openAddress('http://127.0.0.1:4941/page')
    await act(async () => button('More')!.click())
    const offered = () => button('Open in a tab') !== null
    expect(offered()).toBe(true)
    await fire('did-navigate', { url: `syntax-page://${'a'.repeat(32)}/report.html` })
    expect(offered()).toBe(false)
    await fire('did-navigate', { url: 'http://127.0.0.1:4941/page' })
    expect(offered()).toBe(true)
  })
})
