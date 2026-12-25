// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askPanel, usePanelAsks } from '../features/links/open'
import { AGENT_BLANK, browserHolds, SESSION_PARTITION } from './AgentBrowser'
import { addressParts, BrowserPane, loadFailure, toUrl } from './Browser'

// The desktop app's window: the Browser shows its page in a <webview>.
vi.mock('../host', () => ({
  host: { available: true, engine: true, send: () => undefined, on: () => () => undefined },
  listPorts: async () => [],
}))
vi.mock('../chat/store', () => ({ useCurrentChat: () => null, useChatTakesImages: () => true }))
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
  Empty: ({
    title,
    detail,
    action,
  }: {
    title: string
    detail?: string
    action?: { label: string; onClick: () => void }
  }) => (
    <div>
      <p>{title}</p>
      {detail && <p>{detail}</p>}
      {action && (
        <button data-empty-action onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  ),
}))
// The agent's part of the pane, without the engine: a test opens a page as the agent would.
const agent = vi.hoisted(() => ({
  open: null as ((url: string, session: 'user' | 'agent') => void) | null,
}))
vi.mock('./AgentBrowser', async (original) => ({
  ...(await original<typeof import('./AgentBrowser')>()),
  useAgentBrowser: (pane: { open: (url: string, session: 'user' | 'agent') => void }) => {
    agent.open = pane.open
    return { use: null, stop: () => {} }
  },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// The loading line's end is an animation, which happy-dom has none of.
Element.prototype.animate = () => ({ cancel: () => undefined }) as unknown as Animation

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
const field = () => host.querySelector<HTMLInputElement>('input.yl-address__field')!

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

/** The page's view says it shows this address now. */
const navigated = (el: Element, url: string) =>
  act(async () => {
    el.dispatchEvent(Object.assign(new Event('did-navigate'), { url, isMainFrame: true }))
  })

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

describe('an address asked for while the first page has not loaded yet', () => {
  const both = (
    <>
      <PanelOpener />
      <BrowserPane active />
    </>
  )

  it('loads the next typed address instead of only naming it', async () => {
    await act(async () => root.render(both))
    // A server that takes the connection and never answers: the view never gets a page.
    await openAddress('http://127.0.0.1:4703/slow')
    const hanging = view()!
    await act(async () => hanging.dispatchEvent(new Event('did-start-loading')))
    await openAddress('http://127.0.0.1:4703/page')
    const next = view()!
    expect(next).not.toBe(hanging)
    expect(next.getAttribute('src')).toBe('http://127.0.0.1:4703/page')
    expect(field().value).toBe('127.0.0.1:4703/page')
  })

  it('opens a link clicked in a chat, also after Stop', async () => {
    await act(async () => root.render(both))
    await openAddress('http://127.0.0.1:4703/slow')
    const stopped = view()!
    await act(async () => stopped.dispatchEvent(new Event('did-start-loading')))
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
    await act(async () => stopped.dispatchEvent(new Event('did-stop-loading')))
    await act(async () => void askPanel({ tool: 'browser', url: 'http://127.0.0.1:4703/notes' }))
    expect(view()).not.toBe(stopped)
    expect(view()!.getAttribute('src')).toBe('http://127.0.0.1:4703/notes')
  })
})

describe('Escape in the address field', () => {
  it('puts the page’s address back and is spent there, so it stops no agent', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openPage('http://127.0.0.1:4703/page')
    await act(async () => field().focus())
    const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => void field().dispatchEvent(key))
    expect(field().value).toBe('127.0.0.1:4703/page')
    expect(document.activeElement).not.toBe(field())
    expect(key.defaultPrevented).toBe(true)
  })
})

it('takes Ctrl+L to the address field, and leaves Ctrl+Shift+L and a press that is spent', async () => {
  await act(async () => root.render(<BrowserPane active />))
  await openPage('http://127.0.0.1:4703/page')
  const press = async (more: KeyboardEventInit, spent = false) => {
    await act(async () => field().blur())
    const key = new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, cancelable: true, ...more })
    if (spent) key.preventDefault()
    await act(async () => void document.dispatchEvent(key))
    return document.activeElement === field()
  }
  expect(await press({})).toBe(true)
  expect(await press({ key: 'L', shiftKey: true })).toBe(false)
  expect(await press({}, true)).toBe(false)
})

describe('Enter in the address field of an agent’s page', () => {
  const AGENTS = 'https://shop.test/cart?ref=agent'

  /** The agent opens its page: a view in the agent's session, ready. */
  async function agentPage() {
    await act(async () => root.render(<BrowserPane active />))
    await act(async () => agent.open!(AGENTS, 'agent'))
    const el = view()!
    await act(async () => el.dispatchEvent(new Event('dom-ready')))
    expect(el.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    return el
  }
  const focusField = () => act(async () => field().focus())
  const press = () =>
    act(async () => {
      field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  const type = (text: string) =>
    act(async () => {
      const input = field()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

  it('loads the agent’s unchanged address again in the agent’s session, never the user’s', async () => {
    const agents = await agentPage()
    await focusField()
    expect(field().value).toBe(AGENTS)
    await press()
    expect(view()).toBe(agents)
    expect(agents.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    expect(agents.loadURL).toHaveBeenCalledWith(AGENTS)
  })

  it('keeps the agent’s session when the page moved on while the field had focus', async () => {
    const agents = await agentPage()
    await focusField()
    const moved = Object.assign(new Event('did-navigate'), {
      url: 'https://shop.test/checkout',
      isMainFrame: true,
    })
    await act(async () => agents.dispatchEvent(moved))
    await press()
    expect(view()).toBe(agents)
    expect(agents.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    expect(agents.loadURL).toHaveBeenCalledWith('https://shop.test/checkout')
  })

  it('keeps the agent’s session when the typed words are its address again', async () => {
    const agents = await agentPage()
    await focusField()
    await type('https://shop.test/')
    await type(AGENTS)
    await press()
    expect(view()).toBe(agents)
    expect(agents.loadURL).toHaveBeenCalledWith(AGENTS)
  })

  it('leaves the words being typed alone while the page moves on by itself', async () => {
    const agents = await agentPage()
    await focusField()
    await type('docs.te')
    for (const name of ['did-navigate', 'did-navigate-in-page'])
      await act(async () =>
        agents.dispatchEvent(
          Object.assign(new Event(name), { url: 'https://shop.test/', isMainFrame: true }),
        ),
      )
    expect(field().value).toBe('docs.te')
    await type('docs.test')
    await press()
    // Another address, typed by the user: his session, as ever.
    expect(view()).not.toBe(agents)
    expect(view()!.getAttribute('src')).toBe('https://docs.test')
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
  })

  it('puts the page’s new address back when the typing is given up', async () => {
    const agents = await agentPage()
    await focusField()
    await type('docs.te')
    const moved = Object.assign(new Event('did-navigate'), {
      url: 'https://shop.test/next',
      isMainFrame: true,
    })
    await act(async () => agents.dispatchEvent(moved))
    await act(async () =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(field().value).toBe('shop.test/next')
    // The next navigation shows again.
    await act(async () =>
      agents.dispatchEvent(
        Object.assign(new Event('did-navigate'), { url: 'https://shop.test/', isMainFrame: true }),
      ),
    )
    expect(field().value).toBe('shop.test')
  })

  it.each([
    'shop.test',
    'shop.test/',
    'SHOP.Test',
    'https://shop.test',
    'https://SHOP.TEST/',
    '  shop.test/  ',
  ])(
    'reads “%s” as the agent’s own root address: it stays in the agent’s session',
    async (text) => {
      await act(async () => root.render(<BrowserPane active />))
      await act(async () => agent.open!('https://shop.test/', 'agent'))
      const agents = view()!
      await act(async () => agents.dispatchEvent(new Event('dom-ready')))
      await focusField()
      await type(text)
      await press()
      expect(view()).toBe(agents)
      expect(agents.loadURL).toHaveBeenLastCalledWith('https://shop.test/')
    },
  )

  it('reads a path with or without its last slash as the same address', async () => {
    const agents = await agentPage()
    await focusField()
    await type('Shop.test/cart/?ref=agent')
    await press()
    expect(view()).toBe(agents)
    expect(agents.loadURL).toHaveBeenLastCalledWith(AGENTS)
  })

  it.each(['shop.test/other', 'http://shop.test/', 'other.test', 'shop test'])(
    'opens “%s”, another address, in the user’s session',
    async (text) => {
      await act(async () => root.render(<BrowserPane active />))
      await act(async () => agent.open!('https://shop.test/', 'agent'))
      const agents = view()!
      await act(async () => agents.dispatchEvent(new Event('dom-ready')))
      await focusField()
      await type(text)
      await press()
      expect(view()).not.toBe(agents)
      expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
      expect(agents.loadURL).not.toHaveBeenCalled()
    },
  )

  it('opens an address the user typed in the user’s session, in a new view', async () => {
    const agents = await agentPage()
    await focusField()
    await type('shop.test/cart')
    await press()
    const users = view()!
    expect(users).not.toBe(agents)
    expect(users.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    expect(users.getAttribute('src')).toBe('https://shop.test/cart')
    expect(agents.loadURL).not.toHaveBeenCalled()
    // The field holds the address just opened, before the new view has navigated anywhere.
    expect(field().value).toBe('shop.test/cart')
  })

  it('keeps the typed address in the field when the new view’s load fails', async () => {
    await agentPage()
    await focusField()
    await type('https://accounts.example-of-a-long-host.net/login')
    await press()
    const users = view()!
    await act(async () => {
      users.dispatchEvent(
        Object.assign(new Event('did-fail-load'), {
          errorCode: -105,
          errorDescription: 'ERR_NAME_NOT_RESOLVED',
          validatedURL: 'https://accounts.example-of-a-long-host.net/login',
          isMainFrame: true,
        }),
      )
    })
    expect(users.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    expect(field().value).toBe('accounts.example-of-a-long-host.net/login')
  })

  it('loads the user’s own unchanged address again in the user’s session', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const users = await openPage('http://127.0.0.1:4703/page')
    await focusField()
    await press()
    expect(view()).toBe(users)
    expect(users.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    expect(users.loadURL).toHaveBeenCalledWith('http://127.0.0.1:4703/page')
  })
})

describe('the address field says whose session the page runs in', () => {
  const TIP = 'This page runs in the agent’s own browser session, without your sign-ins.'
  const word = () => host.querySelector<HTMLElement>('.yl-address__session')
  /** The word shown, the field's name and its description, in one breath. */
  const said = () => {
    const described = field().getAttribute('aria-describedby')
    return {
      word: word()?.textContent ?? null,
      tip: word()?.getAttribute('title') ?? null,
      name: field().getAttribute('aria-label'),
      description: described ? (document.getElementById(described)?.textContent ?? null) : null,
    }
  }
  const AGENT = { word: 'Agent', tip: TIP, name: 'Address (Agent)', description: TIP }
  const USER = { word: null, tip: null, name: 'Address', description: null }

  async function agentOpens(url: string) {
    await act(async () => agent.open!(url, 'agent'))
    const el = view()!
    await act(async () => el.dispatchEvent(new Event('dom-ready')))
    expect(el.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    return el
  }
  const navigate = (el: Element, url: string) =>
    act(async () => {
      el.dispatchEvent(Object.assign(new Event('did-navigate'), { url, isMainFrame: true }))
    })
  const typeAndPress = async (text: string) => {
    await act(async () => field().focus())
    await openAddress(text)
  }

  it('says nothing on the start page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    expect(said()).toEqual(USER)
  })

  it('says nothing on a page the user opened', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openPage('http://127.0.0.1:4703/page')
    expect(said()).toEqual(USER)
    await act(async () => field().focus())
    expect(said()).toEqual(USER)
  })

  it('says Agent on the agent’s page, at rest, focused, typed over and after its page moves', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const agents = await agentOpens('https://shop.test/cart')
    expect(said()).toEqual(AGENT)
    // The word is not the field's text.
    expect(field().value).toBe('shop.test/cart')
    await act(async () => field().focus())
    expect(said()).toEqual(AGENT)
    expect(field().value).toBe('https://shop.test/cart')
    await act(async () => {
      const input = field()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'x')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Typed over, the page on screen is still the agent's.
    expect(said()).toEqual(AGENT)
    await act(async () => field().blur())
    await navigate(agents, 'https://shop.test/checkout')
    expect(said()).toEqual(AGENT)
    expect(word()!.nextElementSibling!.contains(field())).toBe(true)
  })

  it('keeps saying Agent when Enter loads the agent’s address again in its session', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const agents = await agentOpens('https://shop.test/cart')
    await act(async () => field().focus())
    await act(async () => {
      field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(view()).toBe(agents)
    expect(said()).toEqual(AGENT)
  })

  it('keeps saying Agent while the agent’s page failed to load', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const agents = await agentOpens('https://shop.test/cart')
    await act(async () => {
      agents.dispatchEvent(
        Object.assign(new Event('did-fail-load'), {
          errorCode: -105,
          errorDescription: 'ERR_NAME_NOT_RESOLVED',
          validatedURL: 'https://shop.test/cart',
          isMainFrame: true,
        }),
      )
    })
    expect(host.textContent).toContain('Can’t find this site')
    expect(said()).toEqual(AGENT)
  })

  it('stops saying it once the user types another address and the page moves to his session', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await agentOpens('https://shop.test/cart')
    await typeAndPress('other.test')
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    expect(said()).toEqual(USER)
  })

  it('keeps the agent’s page when a chat’s link is clicked: another Browser takes the link', async () => {
    const panel = (agents: boolean) => (
      <>
        <PanelOpener />
        <BrowserPane active={agents} />
        {!agents && <BrowserPane active />}
      </>
    )
    await act(async () => root.render(panel(true)))
    const agents = await agentOpens('https://shop.test/cart')
    await act(async () => void askPanel({ tool: 'browser', url: 'http://127.0.0.1:4703/notes' }))
    expect(view()).toBe(agents)
    expect(said()).toEqual(AGENT)
    await act(async () => root.render(panel(false)))
    const [first, second] = host.querySelectorAll('webview')
    expect(first).toBe(agents)
    expect(second!.getAttribute('src')).toBe('http://127.0.0.1:4703/notes')
    expect(second!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
  })

  it('never gives the page the user has open to the agent', async () => {
    await act(async () => root.render(<BrowserPane active place="tab browser" />))
    expect(browserHolds('tab browser')).toBe('nothing')
    const users = await openPage('http://127.0.0.1:4703/page')
    expect(browserHolds('tab browser')).toBe('user')
    await act(async () => agent.open!('https://shop.test/cart', 'agent'))
    expect(view()).toBe(users)
    expect(field().value).toBe('127.0.0.1:4703/page')
    expect(said()).toEqual(USER)
  })

  it('tells the panel whose Browser it is: the agent’s, or the user’s once he types in it', async () => {
    await act(async () => root.render(<BrowserPane active place="tab browser" />))
    await act(async () => field().focus())
    expect(browserHolds('tab browser')).toBe('user')
    await act(async () => field().blur())
    await agentOpens('https://shop.test/cart')
    expect(browserHolds('tab browser')).toBe('agent')
    await act(async () => root.render(null))
    expect(browserHolds('tab browser')).toBe('nothing')
  })

  it('stops saying it when the page is closed with Close page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await agentOpens('https://shop.test/cart')
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Close page"]')!.click(),
    )
    expect(view()).toBeNull()
    expect(said()).toEqual(USER)
  })

  it('stops saying it when the agent’s page closes itself', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const agents = await agentOpens('https://shop.test/cart')
    await act(async () => agents.closeItself())
    expect(view()).toBeNull()
    expect(said()).toEqual(USER)
  })

  it('says it again for the agent’s next page after the user’s', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await agentOpens('https://shop.test/cart')
    await typeAndPress('other.test')
    expect(said()).toEqual(USER)
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Close page"]')!.click(),
    )
    await agentOpens('https://shop.test/again')
    expect(said()).toEqual(AGENT)
  })
})

describe('the keyboard after the Browser’s own fields', () => {
  /** The page takes the focus, as Electron's <webview> does. */
  const focusable = (el: FakeView) => {
    el.tabIndex = -1
    return el
  }
  const typeAndPress = async (text: string) => {
    await act(async () => field().focus())
    await openAddress(text)
  }

  it('goes on in the page after Enter, once a new page is ready for it', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await typeAndPress('docs.test')
    const page = focusable(view()!)
    expect(document.activeElement).toBe(document.body)
    await act(async () => page.dispatchEvent(new Event('dom-ready')))
    expect(document.activeElement).toBe(page)
    // Its next document does not take the focus from where the user went.
    const box = document.createElement('input')
    document.body.append(box)
    box.focus()
    await act(async () => page.dispatchEvent(new Event('dom-ready')))
    expect(document.activeElement).toBe(box)

    await typeAndPress('docs.test/next')
    expect(document.activeElement).toBe(page)
  })

  it('does not take the focus from the message box while a page comes in', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await typeAndPress('docs.test')
    const page = focusable(view()!)
    const box = document.createElement('textarea')
    document.body.append(box)
    box.focus()
    await act(async () => page.dispatchEvent(new Event('dom-ready')))
    expect(document.activeElement).toBe(box)
  })

  it('goes on in the page after Escape, in the address field and in find', async () => {
    await act(async () =>
      root.render(
        <section className="yl-pane">
          <BrowserPane active />
        </section>,
      ),
    )
    const page = focusable(await openPage('https://docs.test/'))
    const escape = (el: Element) =>
      act(async () => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
    await act(async () => field().focus())
    await escape(field())
    expect(document.activeElement).toBe(page)

    await act(async () => field().focus())
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true })),
    )
    const find = host.querySelector<HTMLInputElement>('.yl-find__field')!
    Object.assign(page, { findInPage: () => 1, stopFindInPage: () => undefined })
    expect(document.activeElement).toBe(find)
    await escape(find)
    expect(document.activeElement).toBe(page)
  })
})

describe('the page zoom', () => {
  it('shows in every Browser with a page of the site that is zoomed', async () => {
    await act(async () =>
      root.render(
        <>
          <section>
            <BrowserPane active />
          </section>
          <section>
            <BrowserPane active={false} />
          </section>
        </>,
      ),
    )
    const [first, second] = [...host.querySelectorAll('section')]
    // The session keeps one level for the site.
    let level = 1.5
    for (const pane of [first!, second!]) {
      const input = pane.querySelector<HTMLInputElement>('input.yl-address__field')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          'localhost:3000',
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      const page = fakeView(pane.querySelector('webview')!)
      Object.assign(page, {
        getZoomFactor: () => level,
        setZoomFactor: (to: number) => {
          level = to
        },
      })
      await act(async () => page.dispatchEvent(new Event('dom-ready')))
    }
    const shown = () =>
      [first!, second!].map((pane) => pane.querySelector('.f-bpage-zoom')?.textContent ?? null)
    expect(shown()).toEqual(['150 %', '150 %'])
    await act(async () => first!.querySelector<HTMLButtonElement>('.f-bpage-zoom')!.click())
    expect(shown()).toEqual([null, null])
  })
})

describe('what is typed in the address field', () => {
  it.each([
    ['5173', 'http://localhost:5173'],
    [':3000/a', 'http://localhost:3000/a'],
    ['localhost:3000', 'http://localhost:3000'],
    ['[::1]:3000', 'http://[::1]:3000'],
    // Where a dev server says it listens, and names and addresses that are this computer too.
    ['0.0.0.0:8000', 'http://127.0.0.1:8000'],
    ['http://0.0.0.0:8000/a', 'http://127.0.0.1:8000/a'],
    ['tenant.localhost:3000', 'http://tenant.localhost:3000'],
    ['127.0.0.2:3000/x?y', 'http://127.0.0.2:3000/x?y'],
    // Another computer's address is refused in words, never sent to a search engine.
    ['192.168.1.20:3000', 'http://192.168.1.20:3000'],
    ['docs.test/a', 'https://docs.test/a'],
    ['localhostess.test', 'https://localhostess.test'],
    ['what is 0.0.0.0', 'https://duckduckgo.com/?q=what%20is%200.0.0.0'],
    ['1.2.3', 'https://duckduckgo.com/?q=1.2.3'],
  ])('reads “%s” as %s', (typed, url) => {
    expect(toUrl(typed)).toBe(url)
  })
})

describe('a long address in the field at rest', () => {
  const LONG_HOST =
    'https://accounts.google.com.sign-in.example-of-a-long-host.net/login?next=/home'
  const drawn = () => {
    const over = host.querySelector('.yl-address__rest')
    if (!over) return null
    return {
      host: over.querySelector('.yl-address__host')!.textContent,
      path: over.querySelector('.yl-address__path')!.textContent,
    }
  }

  it.each([
    ['https://shop.test/', { host: 'shop.test', rest: '' }],
    ['https://shop.test/cart/', { host: 'shop.test', rest: '/cart' }],
    ['http://127.0.0.1:4703/a?b=c#d', { host: '127.0.0.1:4703', rest: '/a?b=c#d' }],
    ['http://[::1]:5173/x', { host: '[::1]:5173', rest: '/x' }],
    ['https://shop.test?q=1', { host: 'shop.test', rest: '?q=1' }],
    ['about:blank', null],
    ['file:///C:/site/index.html', null],
  ])('splits %s into a host that stays whole and a rest that may be cut', (url, parts) => {
    expect(addressParts(url)).toEqual(parts)
  })

  it('is drawn as its host and its path, the field holding the same words', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openPage(LONG_HOST)
    expect(drawn()).toEqual({
      host: 'accounts.google.com.sign-in.example-of-a-long-host.net',
      path: '/login?next=/home',
    })
    expect(field().value).toBe(LONG_HOST.replace('https://', ''))
    expect(field().hasAttribute('data-rest')).toBe(true)
  })

  it('shows the whole address in the field itself while it has focus', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openPage(LONG_HOST)
    await act(async () => field().focus())
    expect(drawn()).toBeNull()
    expect(field().hasAttribute('data-rest')).toBe(false)
    expect(field().value).toBe(LONG_HOST)
    await act(async () => field().blur())
    expect(drawn()).not.toBeNull()
  })

  it('follows the page to its next address', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('https://shop.test/cart')
    await act(async () => {
      page.dispatchEvent(
        Object.assign(new Event('did-navigate'), {
          url: 'https://checkout.shop.test/pay/step-2',
          isMainFrame: true,
        }),
      )
    })
    expect(drawn()).toEqual({ host: 'checkout.shop.test', path: '/pay/step-2' })
  })

  it('draws nothing over the field on the start page or for an address that is not a web page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    expect(drawn()).toBeNull()
    await openPage('about:blank')
    expect(drawn()).toBeNull()
    expect(field().value).toBe('about:blank')
  })
})

describe('the address field while an agent’s page starts', () => {
  const navigate = (el: Element, url: string) =>
    act(async () => {
      el.dispatchEvent(Object.assign(new Event('did-navigate'), { url, isMainFrame: true }))
    })

  it('stays empty on the agent’s empty first page, never showing about:blank', async () => {
    await act(async () => root.render(<BrowserPane active />))
    // As the agent's open does it: an empty page in the agent's session, then the shell loads its address.
    await act(async () => agent.open!(AGENT_BLANK, 'agent'))
    const agents = view()!
    expect(agents.getAttribute('src')).toBe(AGENT_BLANK)
    expect(field().value).toBe('')
    await act(async () => agents.dispatchEvent(new Event('dom-ready')))
    await navigate(agents, AGENT_BLANK)
    expect(field().value).toBe('')
    await act(async () => field().focus())
    expect(field().value).toBe('')
    await act(async () => field().blur())
    expect(field().value).toBe('')
    await navigate(agents, 'https://shop.test/cart')
    expect(field().value).toBe('shop.test/cart')
  })

  it('stays empty when Escape restores the field on the agent’s empty page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await act(async () => agent.open!(AGENT_BLANK, 'agent'))
    await act(async () => field().focus())
    await act(async () => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(field().value).toBe('')
  })

  it('still shows about:blank when the user opens it himself', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openPage('about:blank')
    expect(view()!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    expect(field().value).toBe('about:blank')
  })
})

describe('a page whose process crashed or stopped answering', () => {
  const states = new Set<(guestId: number, state: 'unresponsive' | 'responsive') => void>()
  const restartBrowserPage = vi.fn(async () => true)
  beforeEach(() => {
    states.clear()
    restartBrowserPage.mockClear()
    ;(globalThis as { harness?: unknown }).harness = {
      onBrowserPageState: (
        listener: (guestId: number, state: 'unresponsive' | 'responsive') => void,
      ) => {
        states.add(listener)
        return () => states.delete(listener)
      },
      restartBrowserPage,
    }
  })
  afterEach(() => {
    delete (globalThis as { harness?: unknown }).harness
  })

  const gone = (el: Element, reason: string) =>
    act(async () => {
      el.dispatchEvent(
        Object.assign(new Event('render-process-gone'), { details: { reason, exitCode: 1 } }),
      )
    })
  const tell = (guestId: number, state: 'unresponsive' | 'responsive') =>
    act(async () => {
      for (const listener of states) listener(guestId, state)
    })
  const navigate = (el: Element, url: string) =>
    act(async () => {
      el.dispatchEvent(Object.assign(new Event('did-navigate'), { url, isMainFrame: true }))
    })
  const overReload = () => host.querySelector<HTMLButtonElement>('[data-empty-action]')

  it('says the page crashed, and Reload loads it again in a new process', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    await gone(page, 'crashed')
    expect(host.textContent).toContain('This page crashed')

    await act(async () => overReload()!.click())
    expect(restartBrowserPage).toHaveBeenCalledWith(7)
    // The restart ends nothing more here; the new document clears the state.
    await navigate(page, 'http://127.0.0.1:4703/page')
    expect(host.textContent).not.toContain('This page crashed')
    expect(overReload()).toBeNull()
  })

  it('says nothing when the process ended cleanly', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    await gone(page, 'clean-exit')
    expect(host.textContent).not.toContain('This page crashed')
  })

  it('reloads a crashed page through the toolbar’s Reload too', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    await gone(page, 'oom')
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')!.click(),
    )
    expect(restartBrowserPage).toHaveBeenCalledWith(7)
    expect(page.reload).not.toHaveBeenCalled()
  })

  it('opens the next typed address over a crashed page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    await gone(page, 'crashed')
    await openAddress('http://127.0.0.1:4703/notes')
    expect(host.textContent).not.toContain('This page crashed')
    expect(page.loadURL).toHaveBeenCalledWith('http://127.0.0.1:4703/notes')
  })

  it('says the page isn’t responding, and stops saying it when it answers again', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openPage('http://127.0.0.1:4703/busy')
    await tell(8, 'unresponsive')
    expect(host.textContent).not.toContain('responding')
    await tell(7, 'unresponsive')
    expect(host.textContent).toContain('This page isn’t responding')
    await tell(7, 'responsive')
    expect(host.textContent).not.toContain('responding')
  })

  it('does not call the end of a restarted page a crash', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/busy')
    await tell(7, 'unresponsive')
    await act(async () => overReload()!.click())
    expect(restartBrowserPage).toHaveBeenCalledWith(7)
    // The shell ends the busy process before it loads the page again.
    await gone(page, 'killed')
    expect(host.textContent).not.toContain('This page crashed')
    expect(host.textContent).not.toContain('responding')
    // A later crash of the reloaded page is one again.
    await navigate(page, 'http://127.0.0.1:4703/busy')
    await gone(page, 'crashed')
    expect(host.textContent).toContain('This page crashed')
  })

  it('leaves the start page when the crashed page is closed', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    await gone(page, 'crashed')
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Close page"]')!.click(),
    )
    expect(host.textContent).not.toContain('This page crashed')
    expect(host.textContent).toContain('Open a page')
  })
})

describe('what the Browser says over a page that failed to load', () => {
  it('names a certificate the site has wrong', () => {
    expect(loadFailure(-202, 'ERR_CERT_AUTHORITY_INVALID', 'https://127.0.0.1:4965/a')).toEqual({
      title: 'This site’s certificate isn’t trusted',
      detail: '127.0.0.1:4965/a · the connection isn’t private, so the page wasn’t opened',
    })
    expect(loadFailure(-201, 'ERR_CERT_DATE_INVALID', 'https://x.test/').title).toBe(
      'This site’s certificate isn’t trusted',
    )
  })

  it('says which addresses the Browser opens when its rules refused one', () => {
    for (const code of [-20, -10, -300, -301])
      expect(loadFailure(code, 'ERR_BLOCKED_BY_CLIENT', 'file:///C:/Windows/win.ini')).toEqual({
        title: 'This address can’t open here',
        detail:
          'file:///C:/Windows/win.ini · the Browser opens https pages, and http pages on this computer',
      })
  })

  it('says it plainly when nothing answered, the site is unknown or there is no connection', () => {
    expect(loadFailure(-102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:4969/x')).toEqual({
      title: 'Can’t reach this page',
      detail: 'Nothing answered at 127.0.0.1:4969/x',
    })
    expect(loadFailure(-105, 'ERR_NAME_NOT_RESOLVED', 'https://nope.invalid/').title).toBe(
      'Can’t find this site',
    )
    expect(loadFailure(-106, 'ERR_INTERNET_DISCONNECTED', 'https://a.test/').title).toBe(
      'No internet connection',
    )
  })

  it('keeps the engine’s words for any other failure', () => {
    expect(loadFailure(-118, 'ERR_CONNECTION_TIMED_OUT', 'https://a.test/')).toEqual({
      title: 'Can’t reach this page',
      detail: 'a.test · connection timed out',
    })
  })
})

describe('an address the Browser’s own rules refuse', () => {
  const blocked = () =>
    Object.assign(new Error("ERR_BLOCKED_BY_CLIENT (-20) loading 'file:///C:/Windows/win.ini'"), {
      errno: -20,
      code: 'ERR_BLOCKED_BY_CLIENT',
    })

  it('says the address can’t open here instead of leaving it blank', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    page.loadURL.mockImplementationOnce(async () => {
      throw blocked()
    })
    await openAddress('file:///C:/Windows/win.ini')
    expect(host.textContent).toContain('This address can’t open here')
    expect(field().value).toBe('file:///C:/Windows/win.ini')
  })

  it('reads the refusal as the <webview> passes it on: a message only', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    page.loadURL.mockImplementationOnce(async () => {
      throw new Error(
        "Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_FAILED (-2) loading 'http://192.168.1.1/'",
      )
    })
    await openAddress('http://192.168.1.1/')
    expect(host.textContent).toContain('This address can’t open here')
  })
  it('says nothing for a load that failed in another way (did-fail-load speaks for those)', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    page.loadURL.mockImplementationOnce(async () => {
      throw Object.assign(new Error('ERR_ABORTED (-3)'), { errno: -3, code: 'ERR_ABORTED' })
    })
    await openAddress('http://127.0.0.1:4703/notes')
    expect(host.textContent).not.toContain('This address can’t open here')
  })

  it('ignores a refusal that comes after the next address was asked for', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    let refuse: (error: Error) => void = () => {}
    page.loadURL.mockImplementationOnce(
      () => new Promise<undefined>((_resolve, reject) => (refuse = reject)),
    )
    await openAddress('http://192.168.1.1/')
    await openAddress('http://127.0.0.1:4703/notes')
    await act(async () => refuse(blocked()))
    expect(host.textContent).not.toContain('This address can’t open here')
  })
})

describe('an address refused on the start page', () => {
  /** Main refuses the view as it attaches: Electron destroys it before it was ever ready. */
  const refuseAtAttach = async () => {
    const el = view()!
    await act(async () => el.dispatchEvent(new Event('destroyed')))
    return el
  }

  it('says the address can’t open here and keeps the address, instead of an empty start page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openAddress('file:///C:/Windows/win.ini')
    await refuseAtAttach()
    expect(host.textContent).toContain('This address can’t open here')
    expect(field().value).toBe('file:///C:/Windows/win.ini')
  })

  it('opens the next address in a new view', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openAddress('file:///C:/Windows/win.ini')
    const refused = await refuseAtAttach()
    await openAddress('http://127.0.0.1:4703/page')
    const next = view()!
    expect(next).not.toBe(refused)
    expect(next.getAttribute('src')).toBe('http://127.0.0.1:4703/page')
    // What it said fades off the page that opens, out of reach.
    const said = [...host.querySelectorAll('.yl-browser__over')]
    expect(said.every((one) => one.hasAttribute('inert'))).toBe(true)
  })

  it('still goes back to the start page when a loaded page closes itself', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('http://127.0.0.1:4703/page')
    await act(async () => page.closeItself())
    expect(host.textContent).not.toContain('This address can’t open here')
    expect(host.querySelector('webview')).toBeNull()
  })
})

/** What the shell says of a page (apps/desktop browser-page-notice.ts), and what it was asked. */
type Notice = 'refused' | 'download' | 'unsaved'
const heard = new Set<(guestId: number, notice: Notice, url: string) => void>()
const outsideOpened: string[] = []
const tellPage = (guestId: number, notice: Notice, url: string) =>
  act(async () => {
    for (const listener of heard) listener(guestId, notice, url)
  })
const noticeShell = {
  onBrowserPageNotice: (listener: (guestId: number, notice: Notice, url: string) => void) => {
    heard.add(listener)
    return () => heard.delete(listener)
  },
  openExternal: async (url: string) => void outsideOpened.push(url),
  leaveBrowserPage: vi.fn(async () => true),
}
const withShell = () => {
  beforeEach(() => {
    outsideOpened.length = 0
    noticeShell.leaveBrowserPage.mockClear()
    ;(globalThis as { harness?: unknown }).harness = noticeShell
  })
  afterEach(() => {
    delete (globalThis as { harness?: unknown }).harness
  })
}
/** The line under the address about the page, while it shows. */
const pageLine = () => host.querySelector('[data-page][data-open]')
const press = (label: string) =>
  act(async () =>
    [...host.querySelectorAll('button')]
      .find((one) => one.textContent === label || one.getAttribute('aria-label') === label)!
      .click(),
  )

describe('a link on the page to an address the Browser doesn’t open', () => {
  withShell()

  it('says so under the address, keeps the page and offers the system’s browser', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('https://docs.test/')
    await navigated(page, 'https://docs.test/')
    expect(pageLine()).toBeNull()
    await tellPage(7, 'refused', 'http://old.test/guide')
    expect(pageLine()!.textContent).toContain('This link can’t open here')
    expect(pageLine()!.querySelector('[title]')!.getAttribute('title')).toBe(
      'http://old.test/guide',
    )
    // The page is not covered, and the address is still its own.
    expect(host.querySelector('.yl-browser__over')).toBeNull()
    expect(field().value).toBe('docs.test')
    await press('Open in your browser')
    expect(outsideOpened).toEqual(['http://old.test/guide'])
    expect(pageLine()).toBeNull()
  })

  it('offers nothing for an address no program is known for, and goes with the page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('https://docs.test/')
    await navigated(page, 'https://docs.test/')
    await tellPage(7, 'refused', 'file:///C:/notes.txt')
    expect(pageLine()!.querySelector('button')).toBeNull()
    await navigated(page, 'https://docs.test/next')
    expect(pageLine()).toBeNull()
  })

  it('says it over the pane when the first address leads there, also before the page is known', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openAddress('https://short.test/x')
    // The shell refuses the redirect before the window has the page's id.
    await tellPage(7, 'refused', 'http://old.test/guide')
    await act(async () => view()!.dispatchEvent(new Event('did-attach')))
    expect(host.textContent).toContain('This address can’t open here')
    expect(host.textContent).toContain('old.test/guide')
    await press('Open in your browser')
    expect(outsideOpened).toEqual(['http://old.test/guide'])
    // The next address still opens.
    await openAddress('https://docs.test/')
    expect(view()!.getAttribute('src')).toBe('https://docs.test/')
  })
})

describe('an address that is a file to download', () => {
  withShell()
  const FILE = 'https://files.test/report.zip'
  /** How a load that became a download ends: as a refused one does. */
  const notAPage = async () => {
    throw new Error(
      `Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_FAILED (-2) loading '${FILE}'`,
    )
  }
  const refusal = () => host.textContent!.includes('This address can’t open here')

  it('leaves the page on screen with its own address, and says nothing over it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => root.render(<BrowserPane active />))
      const page = await openPage('https://docs.test/')
      await navigated(page, 'https://docs.test/')
      page.loadURL.mockImplementationOnce(notAPage)
      await openAddress('files.test/report.zip')
      expect(refusal()).toBe(false)
      await tellPage(7, 'download', FILE)
      await act(async () => vi.advanceTimersByTime(5_000))
      expect(refusal()).toBe(false)
      expect(view()).toBe(page)
      expect(field().value).toBe('docs.test')
    } finally {
      vi.useRealTimers()
    }
  })

  it('still says when an address the Browser opens leads to one it does not', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('https://docs.test/')
    await navigated(page, 'https://docs.test/')
    page.loadURL.mockImplementationOnce(notAPage)
    await openAddress(FILE)
    await tellPage(7, 'refused', 'http://old.test/report.zip')
    expect(refusal()).toBe(true)
    expect(host.textContent).toContain('old.test/report.zip')
  })

  it('goes back to the start page when nothing was open before', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openAddress(FILE)
    await act(async () => view()!.dispatchEvent(new Event('did-attach')))
    await tellPage(7, 'download', FILE)
    expect(view()).toBeNull()
    expect(host.textContent).toContain('Open a page')
    expect(field().value).toBe('')
  })

  it('leaves the page alone when the page itself offers the file', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('https://files.test/')
    await navigated(page, 'https://files.test/')
    await tellPage(7, 'download', FILE)
    expect(view()).toBe(page)
    expect(field().value).toBe('files.test')
  })
})

describe('a page with unsaved changes', () => {
  withShell()
  const openEditor = async () => {
    await act(async () => root.render(<BrowserPane active />))
    const page = await openPage('https://app.test/edit')
    await navigated(page, 'https://app.test/edit')
    return page
  }

  it('is asked about before Reload: Stay keeps it, Leave loads it again', async () => {
    const page = await openEditor()
    await press('Reload')
    await tellPage(7, 'unsaved', '')
    expect(pageLine()!.textContent).toContain('Leave without saving?')
    await press('Stay')
    expect(pageLine()).toBeNull()
    expect(noticeShell.leaveBrowserPage).not.toHaveBeenCalled()
    expect(page.reload).toHaveBeenCalledTimes(1)

    await press('Reload')
    await tellPage(7, 'unsaved', '')
    await press('Leave')
    expect(noticeShell.leaveBrowserPage).toHaveBeenCalledWith(7)
    expect(page.reload).toHaveBeenCalledTimes(3)
    expect(pageLine()).toBeNull()
  })

  it('keeps its own address until the user leaves it for the one typed', async () => {
    const page = await openEditor()
    await openAddress('docs.test')
    await tellPage(7, 'unsaved', '')
    expect(field().value).toBe('app.test/edit')
    await press('Leave')
    expect(page.loadURL).toHaveBeenCalledTimes(2)
    expect(page.loadURL).toHaveBeenLastCalledWith('https://docs.test')
    expect(field().value).toBe('docs.test')
  })

  it('goes where its own link led, or waits for another press when that is not known', async () => {
    const page = await openEditor()
    await tellPage(7, 'unsaved', 'https://app.test/next')
    await press('Leave')
    expect(page.loadURL).toHaveBeenLastCalledWith('https://app.test/next')
    await navigated(page, 'https://app.test/next')

    await tellPage(7, 'unsaved', '')
    await press('Leave')
    expect(page.loadURL).toHaveBeenCalledTimes(1)
    expect(pageLine()!.textContent).toContain('Press again to leave')
    await navigated(page, 'https://app.test/sent')
    expect(pageLine()).toBeNull()
  })
})

describe('Enter in an emptied address field', () => {
  it('puts the page’s address back and loads nothing, as Escape does', async () => {
    await act(async () => root.render(<BrowserPane active />))
    const open = await openPage('http://127.0.0.1:4703/page')
    await act(async () => field().focus())
    await openAddress('')

    expect(field().value).toBe('127.0.0.1:4703/page')
    expect(document.activeElement).not.toBe(field())
    expect(view()).toBe(open)
    expect(open.loadURL).not.toHaveBeenCalled()
    expect(open.reload).not.toHaveBeenCalled()
  })

  it('puts back only spaces typed over the address too', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openPage('http://127.0.0.1:4703/page')
    await act(async () => field().focus())
    await openAddress('   ')
    expect(field().value).toBe('127.0.0.1:4703/page')
  })

  it('keeps an agent’s page in the agent’s session, its address back in the field', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await act(async () => agent.open!('https://shop.test/cart', 'agent'))
    const agents = view()!
    await act(async () => agents.dispatchEvent(new Event('dom-ready')))
    await act(async () => field().focus())
    await openAddress('')

    expect(field().value).toBe('shop.test/cart')
    expect(view()).toBe(agents)
    expect(agents.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    expect(host.querySelector('.yl-address__session')?.textContent).toBe('Agent')
  })

  it('opens nothing on the start page', async () => {
    await act(async () => root.render(<BrowserPane active />))
    await openAddress('')
    expect(view()).toBeNull()
    expect(field().value).toBe('')
    expect(host.textContent).toContain('Open a page')
  })
})
