// @vitest-environment happy-dom
import type { AgentBrowserCommand, ClientMessage, HostMessage } from '@yolren/contracts'
import { act, useRef, useState, type DetailedHTMLProps, type HTMLAttributes } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LINGER_MS,
  NO_PAGE,
  runAgentCommand,
  SESSION_PARTITION,
  shellError,
  scalePng,
  showChat,
  stopAgent,
  useAgentBrowser,
  useAgentBrowserPanel,
  type AgentAct,
  type AgentGuest,
  type BrowserSessionKind,
  type ScaleScreenshot,
} from './AgentBrowser'

// The window's line to the engine: what the Browser sends is recorded, what the engine says
// is played in by the test.
const line = vi.hoisted(() => ({
  sent: [] as ClientMessage[],
  listeners: new Set<(message: HostMessage) => void>(),
  current: null as string | null,
}))
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    send: (message: ClientMessage) => void line.sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      line.listeners.add(listener)
      return () => void line.listeners.delete(listener)
    },
  },
}))
vi.mock('../chat/store', () => ({ useCurrentChat: () => line.current }))

const ID = '00000000-0000-4000-8000-000000000001'
const tell = (message: HostMessage) => {
  for (const listener of line.listeners) listener(message)
}

/**
 * The desktop shell's calls, recorded. Like the real shell (apps/desktop
 * agent-browser-access.ts) it refuses every call for a page that isn't in the agent's session:
 * `pages` says which session each view's page (by id) runs in.
 */
const pages = new Map<number, { session: BrowserSessionKind; view: FakeView }>()
const agentPage = (id: number) => {
  const page = pages.get(id)
  if (page?.session !== 'agent') throw new Error('Not an agent browser tab')
  return page.view
}
const shell = {
  setAgentBrowserGuest: vi.fn(async (id: number, driven: boolean) => {
    if (driven) agentPage(id)
  }),
  agentBrowserIsolated: vi.fn(async (id: number, code: string) => {
    agentPage(id)
    // eslint-disable-next-line no-eval -- the test document stands in for the isolated world
    return (0, eval)(code)
  }),
  agentBrowserAct: vi.fn(async (id: number, act: AgentAct) => {
    const view = agentPage(id)
    switch (act.kind) {
      case 'page':
        return { url: (view['getURL'] as () => string)(), title: 'Shop' }
      case 'script':
        // eslint-disable-next-line no-eval -- the page's own scripts, against the test document
        return (0, eval)(act.code)
      case 'capture':
        return 'data:image/png;base64,AAAA'
      case 'load':
        await (view['loadURL'] as (url: string) => Promise<void>)(act.url)
        return { url: act.url, title: 'Shop' }
    }
  }),
}
;(globalThis as { harness?: unknown }).harness = shell

/** A page whose document is this test's: scripts run against it as they would in the tab. */
function guest(overrides: Partial<AgentGuest> = {}): AgentGuest {
  return {
    loadURL: vi.fn(async () => undefined),
    page: async () => ({ url: 'http://127.0.0.1:5173/checkout', title: 'Checkout' }),
    // eslint-disable-next-line no-eval -- the page's own scripts, against the test document
    executeJavaScript: async (code) => (0, eval)(code),
    // eslint-disable-next-line no-eval -- the test document stands in for the isolated world
    executeIsolated: async (code) => (0, eval)(code),
    capturePng: async () => 'data:image/png;base64,AAAA',
    ...overrides,
  }
}

const run = (command: object, page: AgentGuest, scale: ScaleScreenshot = async () => 'iVBORw0K') =>
  runAgentCommand(
    { id: ID, chat: 'chat-1', ...command } as AgentBrowserCommand,
    page,
    () => [
      { level: 'log', text: 'old', at: 1 },
      { level: 'error', text: 'new', at: 5 },
    ],
    scale,
  )

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('running an agent’s command on a page', () => {
  it('reads a shell error without Electron’s IPC wrapping', () => {
    expect(
      shellError(
        new Error(
          "Error invoking remote method 'harness:agentBrowserAct': Error: ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:4699/'",
        ),
      ).message,
    ).toBe("ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:4699/'")
    expect(shellError('plain').message).toBe('plain')
  })

  it('opens only http and https pages', async () => {
    const page = guest()
    expect(await run({ action: 'open', url: 'http://127.0.0.1:5173/' }, page)).toMatchObject({
      ok: true,
      url: 'http://127.0.0.1:5173/checkout',
      title: 'Checkout',
    })
    expect(await run({ action: 'navigate', url: 'file:///C:/secret.txt' }, page)).toMatchObject({
      ok: false,
    })
    expect(page.loadURL).toHaveBeenCalledTimes(1)
  })

  it('never types into a password or payment field, and says why', async () => {
    document.body.innerHTML = `
      <input id="pw" type="password">
      <input id="card" autocomplete="cc-number">
      <label for="cvc">Security code</label><input id="cvc">
      <input id="otp" name="one-time-code">
      <input id="snake" name="card_number">
      <input id="search" placeholder="Search postcards">
      <input id="email" type="email">`
    const page = guest()
    expect(await run({ action: 'type', selector: '#pw', text: 'x' }, page)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/password/),
    })
    for (const selector of ['#card', '#cvc', '#snake'])
      expect(await run({ action: 'type', selector, text: '4242' }, page), selector).toMatchObject({
        ok: false,
        error: expect.stringMatching(/payment/),
      })
    expect(await run({ action: 'type', selector: '#otp', text: '1' }, page)).toMatchObject({
      ok: false,
    })
    for (const selector of ['#pw', '#card', '#cvc', '#otp', '#snake'])
      expect(document.querySelector<HTMLInputElement>(selector)!.value).toBe('')
    const input = vi.fn()
    document.querySelector('#email')!.addEventListener('input', input)
    expect(
      await run({ action: 'type', selector: '#email', text: 'me@example.com' }, page),
    ).toMatchObject({ ok: true })
    expect(document.querySelector<HTMLInputElement>('#email')!.value).toBe('me@example.com')
    expect(input).toHaveBeenCalledOnce()
    expect(await run({ action: 'type', selector: '#search', text: 'Paris' }, page)).toMatchObject({
      ok: true,
    })
  })

  it('checks and types in its own world, never in the page’s', async () => {
    document.body.innerHTML = '<input id="pw" type="password">'
    const pageWorld = vi.fn(async () => 'ok')
    const page = guest({ executeJavaScript: pageWorld })
    expect(await run({ action: 'type', selector: '#pw', text: 'x' }, page)).toMatchObject({
      ok: false,
    })
    expect(pageWorld).not.toHaveBeenCalled()
  })

  it('clicks by selector or at a point, and refuses a missing element', async () => {
    document.body.innerHTML = '<button id="buy">Buy</button>'
    const button = document.querySelector('#buy')!
    const clicked = vi.fn()
    button.addEventListener('click', clicked)
    const atPoint = vi.spyOn(document, 'elementFromPoint').mockReturnValue(button)
    const page = guest()
    expect(await run({ action: 'click', selector: '#buy' }, page)).toMatchObject({ ok: true })
    expect(await run({ action: 'click', x: 40, y: 60 }, page)).toMatchObject({ ok: true })
    expect(atPoint).toHaveBeenCalledWith(40, 60)
    expect(clicked).toHaveBeenCalledTimes(2)
    expect(await run({ action: 'click', selector: '#gone' }, page)).toMatchObject({
      ok: false,
      error: 'No element matches that selector.',
    })
  })

  it('reads text, treating a selector as data, not code', async () => {
    document.body.innerHTML = '<main id="main">Hello there</main>'
    const page = guest({
      // happy-dom has no layout, so innerText is its textContent here.
      // eslint-disable-next-line no-eval -- the page's own scripts, against the test document
      executeJavaScript: async (code) => (0, eval)(code.replaceAll('innerText', 'textContent')),
    })
    expect(await run({ action: 'read_text', selector: '#main' }, page)).toMatchObject({
      ok: true,
      text: 'Hello there',
    })
    const hostile = await run({ action: 'read_text', selector: `x'); alert(1); ('` }, page)
    expect(hostile.ok).toBe(false)
  })

  it('sends a screenshot at the page’s CSS width, and the console since a time', async () => {
    const scale = vi.fn<ScaleScreenshot>(async () => 'iVBORw0K')
    let cssWidth: number | undefined = 800
    const page = guest({
      // eslint-disable-next-line no-eval -- the test document stands in for the isolated world
      executeIsolated: async (code) => (code === 'window.innerWidth' ? cssWidth : (0, eval)(code)),
    })
    expect(await run({ action: 'screenshot' }, page, scale)).toMatchObject({
      ok: true,
      png: 'iVBORw0K',
    })
    expect(scale).toHaveBeenLastCalledWith('data:image/png;base64,AAAA', 800, true)
    cssWidth = 2400
    await run({ action: 'screenshot' }, page, scale)
    expect(scale).toHaveBeenLastCalledWith('data:image/png;base64,AAAA', 1600, true)
    cssWidth = undefined
    await run({ action: 'screenshot' }, page, scale)
    expect(scale).toHaveBeenLastCalledWith('data:image/png;base64,AAAA', 1600, false)
    expect(await run({ action: 'console', since: 2 }, page)).toMatchObject({
      ok: true,
      console: [{ level: 'error', text: 'new', at: 5 }],
    })
  })

  it('draws a capture on white at the width asked for', async () => {
    vi.spyOn(Image.prototype, 'decode').mockResolvedValue(undefined)
    vi.spyOn(Image.prototype, 'naturalWidth', 'get').mockReturnValue(800)
    vi.spyOn(Image.prototype, 'naturalHeight', 'get').mockReturnValue(600)
    const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() }
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,iVBORw0K',
    )
    expect(await scalePng('data:image/png;base64,AAAA', 1000, true)).toBe('iVBORw0K')
    const drawn = getContext.mock.contexts[0] as HTMLCanvasElement
    expect([drawn.width, drawn.height]).toEqual([1000, 750])
    expect(context.fillStyle).toBe('#fff')
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 1000, 750)
  })

  it('answers a failed page action with its reason instead of throwing', async () => {
    const page = guest({
      loadURL: async () => {
        throw new Error('ERR_CONNECTION_REFUSED (-102)')
      },
    })
    expect(await run({ action: 'open', url: 'http://127.0.0.1:9/' }, page)).toEqual({
      id: ID,
      ok: false,
      error: 'ERR_CONNECTION_REFUSED (-102)',
    })
  })
})

/* ---------- The Browser running commands the engine hands it ---------- */

type FakeView = HTMLElement & Record<string, unknown>

/** Next view: no page id until `attachGuest`, as a <webview> just put in the DOM. */
let attachLater = false

/** A <webview> stand-in: its page is the test document. */
/** Each new view gets the next page id, as each new <webview> gets a new guest. */
let nextId = 42
function fakeView(el: HTMLElement): FakeView {
  const view = el as FakeView
  if (view['getWebContentsId']) return view
  let url = el.getAttribute('src') ?? ''
  const own = nextId++
  const session: BrowserSessionKind =
    el.getAttribute('partition') === SESSION_PARTITION.agent ? 'agent' : 'user'
  pages.set(own, { session, view })
  let id: number | undefined = attachLater ? undefined : own
  Object.assign(view, {
    getWebContentsId: () => {
      if (id === undefined)
        throw new Error(
          'The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.',
        )
      return id
    },
    // Electron's order: `did-attach` is dispatched, the id its create call returned is
    // stored a task later.
    attachGuest: () => {
      view.dispatchEvent(new Event('did-attach'))
      setTimeout(() => {
        id = own
      }, 0)
    },
    getURL: () => url,
    loadURL: vi.fn(async (to: string) => {
      url = to
    }),
    // The page's own world, which the agent must never reach from the window.
    executeJavaScript: vi.fn(async () => {
      throw new Error('the window ran a script in the page itself')
    }),
    capturePage: vi.fn(async () => {
      throw new Error('the window captured the page itself')
    }),
  })
  return view
}

let root: Root
let host: HTMLElement
const opened: string[] = []
let viewEl: FakeView | null = null

/** Lets a test open a page as the user would (address field), in the user's session. */
let userOpens: ((url: string) => void) | null = null

/** His Browser pane, as far as the agent's part sees it: a new view when the session changes. */
function Pane({ active }: { active: boolean }) {
  const [page, setPage] = useState<{
    url: string
    session: BrowserSessionKind
    mount: number
  } | null>(null)
  const view = useRef<HTMLElement | null>(null)
  const ready = useRef(true)
  const open = (url: string, session: BrowserSessionKind) => {
    opened.push(`${session} ${url}`)
    setPage((was) =>
      was && was.session === session
        ? { ...was, url }
        : { url, session, mount: (was?.mount ?? 0) + 1 },
    )
  }
  userOpens = (url) => open(url, 'user')
  const agent = useAgentBrowser({
    active,
    view,
    ready,
    first: page?.url ?? null,
    url: page?.url ?? '',
    session: page?.session ?? 'user',
    mount: page?.mount ?? 0,
    open,
  })
  return (
    <div>
      {page && (
        <webview-stub
          key={page.mount}
          src={page.url}
          partition={SESSION_PARTITION[page.session]}
          ref={(el: HTMLElement | null) => {
            view.current = el ? fakeView(el) : null
            if (el) viewEl = view.current as FakeView | null
          }}
        />
      )}
      <p id="bar">{agent.use ? (agent.use.stopped ? 'stopped' : 'using') : 'none'}</p>
    </div>
  )
}

function Panel({ onOpen }: { onOpen: (tool: 'browser') => void }) {
  useAgentBrowserPanel(onOpen)
  return null
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'webview-stub': DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string
        partition?: string
      }
    }
  }
}

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}
const answers = () =>
  line.sent.flatMap((message) => (message.type === 'browser.answer' ? [message.answer] : []))
const command = (fields: Record<string, unknown>, id = ID): AgentBrowserCommand =>
  ({ id, chat: 'chat-1', ...fields }) as AgentBrowserCommand

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  line.sent.length = 0
  opened.length = 0
  viewEl = null
  attachLater = false
  pages.clear()
  nextId = 42
  for (const call of Object.values(shell)) call.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

describe('the Browser that’s up runs the agent’s commands', () => {
  it('says which chat is on screen, once, and brings the Browser up for a command', async () => {
    const onOpen = vi.fn()
    line.current = 'chat-1'
    await act(async () => root.render(<Panel onOpen={onOpen} />))
    expect(line.sent).toEqual([{ type: 'browser.show', shown: 'chat-1' }])
    showChat('chat-1')
    expect(line.sent).toHaveLength(1)
    await act(async () =>
      tell({ type: 'browser.command', command: command({ action: 'screenshot' }, 'x') }),
    )
    expect(onOpen).toHaveBeenCalledWith('browser')
    // Another chat up: the bar's news was the last one's.
    showChat('chat-2')
    expect(line.sent.at(-1)).toEqual({ type: 'browser.show', shown: 'chat-2' })
    showChat('chat-1')
  })

  it('opens the agent’s first page as if typed, and answers once it has loaded', async () => {
    await act(async () => root.render(<Pane active />))
    await act(async () =>
      tell({
        type: 'browser.command',
        command: command({ action: 'open', url: 'https://shop.test/' }),
      }),
    )
    await flush()
    expect(opened).toEqual(['agent https://shop.test/'])
    expect(host.querySelector('#bar')!.textContent).toBe('using')
    expect(answers()).toEqual([])
    await act(async () => viewEl!.dispatchEvent(new Event('did-stop-loading')))
    await flush()
    expect(answers()).toEqual([{ id: ID, ok: true, url: 'https://shop.test/', title: 'Shop' }])
    // The page is the agent's while it uses it: its downloads are dropped.
    expect(shell.setAgentBrowserGuest).toHaveBeenLastCalledWith(42, true)
  })

  it('waits for the first page’s id, which Electron stores only after did-attach', async () => {
    attachLater = true
    await act(async () => root.render(<Pane active />))
    await act(async () =>
      tell({
        type: 'browser.command',
        command: command({ action: 'open', url: 'https://shop.test/' }, 'c-21'),
      }),
    )
    await flush()
    await act(async () => (viewEl!['attachGuest'] as () => void)())
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80))
    })
    await act(async () => viewEl!.dispatchEvent(new Event('did-stop-loading')))
    await flush()
    expect(answers()).toEqual([{ id: 'c-21', ok: true, url: 'https://shop.test/', title: 'Shop' }])
    expect(shell.setAgentBrowserGuest).toHaveBeenLastCalledWith(42, true)
  })

  it('says why a first page couldn’t load', async () => {
    await act(async () => root.render(<Pane active />))
    await act(async () =>
      tell({
        type: 'browser.command',
        command: command({ action: 'open', url: 'http://127.0.0.1:9/' }, 'c-2'),
      }),
    )
    await flush()
    const fail = Object.assign(new Event('did-fail-load'), {
      errorCode: -102,
      errorDescription: 'ERR_CONNECTION_REFUSED',
      validatedURL: 'http://127.0.0.1:9/',
      isMainFrame: true,
    })
    await act(async () => viewEl!.dispatchEvent(fail))
    await flush()
    expect(answers()).toEqual([
      {
        id: 'c-2',
        ok: false,
        error: "ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:9/'",
      },
    ])
  })

  it('refuses anything but a page to open while none is open', async () => {
    await act(async () => root.render(<Pane active />))
    await act(async () =>
      tell({ type: 'browser.command', command: command({ action: 'screenshot' }, 'c-3') }),
    )
    await flush()
    expect(answers()).toEqual([{ id: 'c-3', ok: false, error: NO_PAGE }])
    expect(opened).toEqual([])
  })

  it('leaves the command to the Browser that’s up', async () => {
    await act(async () => root.render(<Pane active={false} />))
    await act(async () =>
      tell({ type: 'browser.command', command: command({ action: 'screenshot' }, 'c-4') }),
    )
    await flush()
    expect(answers()).toEqual([])
    await act(async () => root.render(<Pane active />))
    await flush()
    expect(answers()).toEqual([{ id: 'c-4', ok: false, error: NO_PAGE }])
  })

  it('Stop ends the use: the bar says so, then goes, and a late answer goes nowhere', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => root.render(<Pane active={false} />))
    await act(async () =>
      tell({ type: 'browser.command', command: command({ action: 'screenshot' }, 'c-5') }),
    )
    expect(host.querySelector('#bar')!.textContent).toBe('using')
    await act(async () => stopAgent())
    expect(line.sent.at(-1)).toEqual({ type: 'browser.stop', chat: 'chat-1' })
    expect(host.querySelector('#bar')!.textContent).toBe('stopped')
    await act(async () => root.render(<Pane active />))
    await flush()
    expect(answers()).toEqual([])
    await act(async () => vi.advanceTimersByTime(LINGER_MS))
    expect(host.querySelector('#bar')!.textContent).toBe('none')
  })

  it('opens the agent’s page in the agent’s session, never the user’s', async () => {
    await act(async () => root.render(<Pane active />))
    await act(async () =>
      tell({
        type: 'browser.command',
        command: command({ action: 'open', url: 'https://shop.test/' }, 'c-30'),
      }),
    )
    await flush()
    expect(viewEl!.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    expect(pages.get(42)?.session).toBe('agent')
  })

  it('moves a page the user has open into the agent’s session before a command runs', async () => {
    await act(async () => root.render(<Pane active />))
    // The user's own page, in the user's session (signed in).
    await act(async () => userOpens!('https://mail.test/inbox'))
    const usersView = viewEl!
    expect(usersView.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    expect(pages.get(42)?.session).toBe('user')

    document.body.insertAdjacentHTML('beforeend', '<p id="note">hello</p>')
    await act(async () =>
      tell({
        type: 'browser.command',
        command: command({ action: 'read_text', selector: '#note' }, 'c-31'),
      }),
    )
    await flush()
    // A new view in the agent's session, the same address reloaded there.
    expect(opened).toEqual(['user https://mail.test/inbox', 'agent https://mail.test/inbox'])
    expect(viewEl).not.toBe(usersView)
    expect(viewEl!.getAttribute('partition')).toBe(SESSION_PARTITION.agent)
    await act(async () => viewEl!.dispatchEvent(new Event('did-stop-loading')))
    await flush()
    expect(answers()).toEqual([
      { id: 'c-31', ok: true, url: 'https://mail.test/inbox', title: 'Shop', text: 'hello' },
    ])
    // Only the agent's page (43) was ever driven or asked anything; the user's (42) never.
    const asked = [
      ...shell.setAgentBrowserGuest.mock.calls.filter(([, driven]) => driven),
      ...shell.agentBrowserAct.mock.calls,
      ...shell.agentBrowserIsolated.mock.calls,
    ].map(([id]) => id)
    expect(asked.length).toBeGreaterThan(0)
    expect(new Set(asked)).toEqual(new Set([43]))
    expect(usersView['executeJavaScript']).not.toHaveBeenCalled()
    expect(usersView['capturePage']).not.toHaveBeenCalled()
  })

  it('a page the user opens again goes back to the user’s session, and the agent can’t use it', async () => {
    await act(async () => root.render(<Pane active />))
    await act(async () =>
      tell({
        type: 'browser.command',
        command: command({ action: 'open', url: 'https://shop.test/' }, 'c-32'),
      }),
    )
    await flush()
    await act(async () => viewEl!.dispatchEvent(new Event('did-stop-loading')))
    await flush()
    // The user types an address: a new view, in the user's session.
    await act(async () => userOpens!('https://bank.test/'))
    expect(viewEl!.getAttribute('partition')).toBe(SESSION_PARTITION.user)
    const usersId = (viewEl!['getWebContentsId'] as () => number)()
    expect(pages.get(usersId)?.session).toBe('user')
    // The shell refuses every agent call for it.
    await expect(shell.agentBrowserAct(usersId, { kind: 'page' })).rejects.toThrow(
      'Not an agent browser tab',
    )
    await expect(shell.setAgentBrowserGuest(usersId, true)).rejects.toThrow(
      'Not an agent browser tab',
    )
    // The agent's next command moves it again rather than using it.
    await act(async () =>
      tell({ type: 'browser.command', command: command({ action: 'console' }, 'c-33') }),
    )
    await flush()
    expect(opened.at(-1)).toBe('agent https://bank.test/')
    await act(async () => viewEl!.dispatchEvent(new Event('did-stop-loading')))
    await flush()
    expect(answers().at(-1)).toMatchObject({ id: 'c-33', ok: true, url: 'https://bank.test/' })
  })

  it('takes back a command the engine ended', async () => {
    await act(async () => root.render(<Pane active={false} />))
    await act(async () =>
      tell({ type: 'browser.command', command: command({ action: 'screenshot' }, 'c-6') }),
    )
    await act(async () => tell({ type: 'browser.ended', id: 'c-6' }))
    await act(async () => root.render(<Pane active />))
    await flush()
    expect(answers()).toEqual([])
  })
})
