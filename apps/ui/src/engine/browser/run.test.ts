// @vitest-environment happy-dom
import type { AgentBrowserCommand } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REFUSED, runAgentCommand, type AgentPage, type AgentView } from './run'

const ID = '00000000-0000-4000-8000-000000000001'

type Harness = {
  setAgentBrowserGuest?: (id: number, driven: boolean) => Promise<void>
  agentBrowserIsolated?: (id: number, code: string) => Promise<unknown>
}
const page = window as unknown as { harness?: Harness }

/** A Browser pane whose page is this test document: scripts run against it as in the tab. */
function pane(over: Partial<AgentPage> = {}, loaded = true): AgentPage {
  const view: AgentView = {
    getURL: () => 'http://127.0.0.1:5173/checkout',
    getTitle: () => 'Checkout',
    isLoading: () => false,
    getWebContentsId: () => 7,
    executeJavaScript: async (code) => (0, eval)(code),
    capturePage: async () => ({ isEmpty: () => true, toDataURL: () => '' }),
  }
  return {
    go: vi.fn(async (url: string) => ({ url, title: 'App' })),
    settle: async () => ({ url: view.getURL(), title: view.getTitle() }),
    view: () => (loaded ? view : null),
    lines: () => [
      { level: 'info', text: 'old', time: 1 },
      { level: 'warning', text: 'new', time: 5 },
    ],
    ...over,
  }
}

const run = (command: object, on: AgentPage = pane()) =>
  runAgentCommand({ id: ID, ...command } as AgentBrowserCommand, on)

let driven: ReturnType<typeof vi.fn>

beforeEach(() => {
  driven = vi.fn(async () => undefined)
  page.harness = {
    setAgentBrowserGuest: driven as Harness['setAgentBrowserGuest'],
    // The test document stands in for TasteCode's own world on the page.
    agentBrowserIsolated: async (_id, code) => (0, eval)(code),
  }
})

afterEach(() => {
  document.body.innerHTML = ''
  delete page.harness
})

describe('running an agent browser command', () => {
  it('opens a page and says where it ended up, or why it could not', async () => {
    expect(await run({ action: 'open', url: 'http://127.0.0.1:5173/' })).toEqual({
      id: ID,
      ok: true,
      url: 'http://127.0.0.1:5173/',
      title: 'App',
    })
    const failing = pane({
      go: async (url) => ({ url, title: '', error: 'ERR_CONNECTION_REFUSED' }),
    })
    expect(await run({ action: 'navigate', url: 'http://127.0.0.1:9/' }, failing)).toEqual({
      id: ID,
      ok: false,
      error: "Couldn't load http://127.0.0.1:9/: ERR_CONNECTION_REFUSED",
    })
    // The page is the agent's while it uses it: the shell drops the downloads it starts.
    expect(driven).toHaveBeenCalledWith(7, true)
  })

  it('needs a page for everything but opening one', async () => {
    expect(await run({ action: 'read_text' }, pane({}, false))).toEqual({
      id: ID,
      ok: false,
      error: REFUSED.noPage,
    })
  })

  it('never types into a password or payment field, and says why', async () => {
    document.body.innerHTML = `
      <input id="pw" type="password">
      <input id="card" autocomplete="cc-number">
      <label for="cvc">Security code</label><input id="cvc">
      <input id="email" type="email">`
    expect(await run({ action: 'type', selector: '#pw', text: 'x' })).toMatchObject({
      ok: false,
      error: REFUSED.password,
    })
    for (const selector of ['#card', '#cvc'])
      expect(await run({ action: 'type', selector, text: '4242' }), selector).toMatchObject({
        ok: false,
        error: REFUSED.payment,
      })
    expect(await run({ action: 'type', selector: '#email', text: 'a@b.dev' })).toMatchObject({
      ok: true,
      url: 'http://127.0.0.1:5173/checkout',
    })
    expect(document.querySelector<HTMLInputElement>('#email')?.value).toBe('a@b.dev')
  })

  it('clicks and types only in its own world on the page', async () => {
    document.body.innerHTML = '<button id="buy">Buy</button>'
    const clicked = vi.fn()
    document.querySelector('#buy')?.addEventListener('click', clicked)
    expect(await run({ action: 'click', selector: '#buy' })).toMatchObject({ ok: true })
    expect(clicked).toHaveBeenCalledOnce()
    expect(await run({ action: 'click', selector: '#gone' })).toMatchObject({
      ok: false,
      error: REFUSED.missing,
    })
    // A shell without TasteCode's own world: no click and no typing at all.
    page.harness = { setAgentBrowserGuest: driven as Harness['setAgentBrowserGuest'] }
    expect(await run({ action: 'click', selector: '#buy' })).toMatchObject({
      ok: false,
      error: REFUSED.noIsolated,
    })
    expect(clicked).toHaveBeenCalledOnce()
  })

  it("reads the page's text and its console since a time", async () => {
    document.body.innerHTML = '<main><h1 id="title">Hello</h1></main>'
    expect(await run({ action: 'read_text', selector: '#title' })).toMatchObject({
      ok: true,
      text: 'Hello',
    })
    expect(await run({ action: 'read_text', selector: '#nothing' })).toMatchObject({
      ok: false,
      error: REFUSED.missing,
    })
    expect(await run({ action: 'console', since: 2 })).toMatchObject({
      ok: true,
      console: [{ level: 'warn', text: 'new', at: 5 }],
    })
  })

  it('says so when the page is not on screen to capture', async () => {
    expect(await run({ action: 'screenshot' })).toEqual({
      id: ID,
      ok: false,
      error: REFUSED.hidden,
    })
  })
})
