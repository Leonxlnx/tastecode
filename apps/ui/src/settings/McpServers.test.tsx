// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fieldIn, typeInto } from './Form.test-support'
import type { AgentMcpState } from '@yolren/contracts'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const shown = vi.hoisted(() => ({
  state: null as AgentMcpState | null,
  asked: [] as string[],
  agents: [] as { id: string; name: string; installed: boolean }[],
  added: { ok: true, applies: 'running' } as object,
}))
vi.mock('../agents', async (original) => ({
  ...(await original<object>()),
  useAgents: () => ({ known: true, agents: shown.agents }),
}))
vi.mock('../features/mcp/store', async (original) => ({
  ...(await original<object>()),
  useAgentMcp: () => shown.state,
  serverDo: async (_agent: string, _cwd: string, _server: string, action: string) => {
    shown.asked.push(action)
    return { ok: true }
  },
  addServer: async () => shown.added,
  watchMcp: () => {},
  unwatchMcp: () => {},
}))

const { McpServers } = await import('./McpServers')
const { askSettings } = await import('../settingsAsk')
const { PRODUCT_NAME } = await import('../product')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

const state = (
  agent: string,
  name: string,
  caps: { listed: boolean; add: boolean; hide: boolean },
) =>
  ({
    agents: [{ id: agent, name }],
    agentsKnown: true,
    agent,
    cwd: 'E:/repo',
    known: true,
    loading: false,
    checking: false,
    listed: caps.listed,
    can: { add: caps.add, turnOffByName: caps.hide, cancelSignIn: false },
    servers: [],
  }) as unknown as AgentMcpState

const one = (name: string, more: object) =>
  ({
    id: name,
    name,
    from: 'agent',
    on: true,
    state: 'ready',
    tools: [],
    resources: 0,
    templates: 0,
    can: {},
    ...more,
  }) as unknown as AgentMcpState['servers'][number]

let root: Root
let page: HTMLElement
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

describe("Settings › Connections on an agent's own page", () => {
  const agents = (...names: string[]) =>
    names.map((name) => ({ id: `acp:${name.toLowerCase()}`, name, installed: true }))

  it('names the agent, not what it is reached through, and says who else gets them', () => {
    shown.state = state('acp', 'ACP', { listed: false, add: true, hide: false })
    shown.agents = agents('Kiro', 'Devin', 'Droid')
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" only="acp:kiro" />))
    expect(page.textContent).toContain('Give Kiro your tools')
    expect(page.textContent).toContain('Devin and Droid use these too.')
    expect(page.textContent).not.toContain('ACP')

    shown.agents = agents('Kiro')
    act(() => root.render(<McpServers cwd="E:/repo" project="again" only="acp:kiro" />))
    expect(page.textContent).not.toContain('these too')
    shown.agents = agents('Kiro', 'Devin', 'Droid', 'Kilo', 'Goose')
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" only="acp:kiro" />))
    expect(page.textContent).toContain('Devin, Droid and 2 more use these too.')
  })

  it("shows nobody else's where the agent has none", () => {
    shown.state = { ...state('', '', { listed: false, add: false, hide: false }), known: false }
    shown.agents = [{ id: 'cursor', name: 'Cursor', installed: false }]
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" only="cursor" />))
    expect(page.textContent).toContain('Cursor isn’t installed')
    expect(page.textContent).not.toContain('Add a connection')
  })
})

describe('Settings › Connections: an agent without MCP', () => {
  it('says the agent takes no MCP servers instead of "none yet" and servers it cannot show', () => {
    shown.state = state('pi', 'Pi', { listed: false, add: false, hide: false })
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    expect(page.textContent).toContain('Pi can’t use connections')
    expect(page.textContent).not.toContain('Nothing connected yet')
    expect(page.textContent).not.toContain('can’t be shown here')
  })

  it('shows whose a connection is, by its address, and what goes on with it in its place', () => {
    shown.state = {
      ...state('claude-code', 'Claude Code', { listed: true, add: true, hide: false }),
      servers: [
        one('notes', { kind: 'http', detail: 'mcp.notion.com' }),
        one('playwright', { kind: 'stdio', detail: 'npx' }),
        one('github', { kind: 'http', detail: 'mcp.example.org' }),
        one('figma', { kind: 'http', detail: 'mcp.figma.com', state: 'failed' }),
        one('linear', { kind: 'http', detail: 'mcp.linear.app', on: false }),
      ],
    } as unknown as AgentMcpState
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    const icons = [...page.querySelectorAll('.f-mcp-mark')]
    const looks = icons.map((icon) => {
      const mark = icon.querySelector<HTMLElement>('.yl-logo')
      if (!mark) return 'none'
      return /brands\/([a-z]+)/.exec(mark.getAttribute('style') ?? '')?.[1] ?? 'letter'
    })
    // One that calls itself GitHub and answers elsewhere wears a letter, not GitHub's mark.
    expect(looks).toEqual(['notion', 'playwright', 'letter', 'none', 'linear'])
    expect(icons.map((icon) => icon.hasAttribute('data-off'))).toEqual([
      false,
      false,
      false,
      false,
      true,
    ])
  })

  it('says once where a connection is from, and nothing that isn’t so of one added here', () => {
    const one = (id: string, from: 'agent' | 'tastecode') => ({
      id,
      name: id,
      from,
      kind: 'http',
      on: true,
      state: 'ready',
      tools: [],
      resources: 0,
      templates: 0,
      can: {},
    })
    shown.state = {
      ...state('claude-code', 'Claude Code', { listed: true, add: true, hide: false }),
      servers: [one('mine', 'tastecode'), one('its', 'agent')],
    } as unknown as AgentMcpState
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    const notes = [...page.querySelectorAll('.yl-set__detail')].map((detail) =>
      [...detail.querySelectorAll('.yl-set__note')].map((note) => note.textContent),
    )
    expect(notes).toEqual([
      [`Added in ${PRODUCT_NAME} for Claude Code, in this project only.`],
      ['From Claude Code’s own settings, so every project gets it.'],
    ])
  })

  it('offers Cancel on a sign-in under way, though no agent declares it can cancel', () => {
    shown.state = {
      ...state('claude-code', 'Claude Code', { listed: true, add: true, hide: false }),
      servers: [
        {
          id: 'docs',
          name: 'docs',
          from: 'agent',
          on: true,
          state: 'ready',
          auth: 'needed',
          tools: [],
          resources: 0,
          templates: 0,
          can: { signIn: true },
        },
      ],
      signIn: { server: 'docs', state: 'waiting' },
    } as unknown as AgentMcpState
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    const line = page.querySelector('.yl-set__line')!
    expect(
      [...line.querySelectorAll(':scope > button.yl-set__btn')].map((b) => b.textContent),
    ).toEqual(['Cancel'])
  })

  // The reason stood only inside the folded row: outside, "Sign in" was there as if nothing was.
  it('says on the row itself that the sign-in failed, until the next one', () => {
    const at = (signIn: object) => {
      shown.state = {
        ...state('claude-code', 'Claude Code', { listed: true, add: true, hide: false }),
        servers: [
          one('figma', { auth: 'needed', can: { signIn: true } }),
          one('docs', { auth: 'needed', can: { signIn: true } }),
        ],
        signIn,
      } as unknown as AgentMcpState
      act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
      return [...page.querySelectorAll('.yl-set__row > .yl-set__state')].map((s) => s.textContent)
    }
    expect(at({ server: 'figma', state: 'failed', error: 'access_denied' })).toEqual([
      'Sign-in failed',
      '',
    ])
    expect(at({ server: 'figma', state: 'waiting' })).toEqual(['Waiting for your browser', ''])
  })

  it('says before "Sign in again" that the sign-in it has may end', async () => {
    shown.asked = []
    shown.state = {
      ...state('claude-code', 'Claude Code', { listed: true, add: true, hide: false }),
      servers: [
        {
          id: 'docs',
          name: 'docs',
          from: 'agent',
          on: true,
          state: 'ready',
          auth: 'signedIn',
          tools: [],
          resources: 0,
          templates: 0,
          can: { signIn: true },
        },
      ],
    } as unknown as AgentMcpState
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    const press = async (label: string) => {
      const found = [...page.querySelectorAll('button')].find((b) => b.textContent === label)!
      await act(async () => found.click())
    }
    await press('Sign in again')
    expect(shown.asked).toEqual([])
    expect(page.textContent).toContain('The sign-in it has now may end, also if you cancel.')
    await press('Keep it')
    expect(page.textContent).not.toContain('may end')
    await press('Sign in again')
    await press('Sign in again')
    expect(shown.asked).toEqual(['signIn'])
  })

  it('asks for a project first when there is none, not to pick one in the sidebar', () => {
    // Settings falls back to the first opened project, so no folder means no project at all.
    shown.state = state('codex', 'Codex', { listed: true, add: true, hide: true })
    act(() => root.render(<McpServers cwd="" project={null} />))
    expect(page.textContent).toContain('Open a project first')
    expect(page.textContent).not.toContain('in the sidebar')
  })

  it('says "Nothing connected yet" for an agent that can add them', () => {
    shown.state = state('codex', 'Codex', { listed: true, add: true, hide: true })
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    expect(page.textContent).toContain('Nothing connected yet')
  })
})

describe('Settings › Connections: adding one', () => {
  const type = (label: string, words: string) => typeInto(fieldIn(page, label), words)
  const open = () => {
    shown.state = state('codex', 'Codex', { listed: true, add: true, hide: false })
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    act(() => page.querySelector<HTMLElement>('.yl-set__add')!.click())
  }

  it('says why a name can’t be used, not only a gray Add', async () => {
    open()
    await type('Name', '!!')
    await type('Address or command', 'https://mcp.example.com/mcp')
    const add = page.querySelector<HTMLButtonElement>('form [type="submit"]')!
    expect(add.disabled).toBe(true)
    expect(page.querySelector('[role="alert"]')!.textContent).toBe(
      'The name needs a letter or a number.',
    )
    // Several words are a name as any other (engine/mcp/words.ts makes its id).
    await type('Name', 'My tools')
    expect(add.disabled).toBe(false)
  })

  it('opens with its form where the chat box asked to add one, once', () => {
    shown.state = state('codex', 'Codex', { listed: true, add: true, hide: false })
    askSettings('connections', true)
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    expect(page.querySelector('form')).not.toBeNull()
    act(() => root.render(null))
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    expect(page.querySelector('form')).toBeNull()
  })

  // The window still has the list Settings showed last; the asked agent's comes a moment later.
  it('opens the asked form with its own agent’s list, not with another’s before it', () => {
    const caps = { listed: true, add: true, hide: false }
    const show = (agent: string, more: Partial<AgentMcpState> = {}, only = 'codex') => {
      shown.state = { ...state(agent, agent, caps), ...more }
      act(() => root.render(<McpServers cwd="E:/repo" project="repo" only={only} />))
      return page.querySelector('form')
    }
    askSettings('connections', true)
    expect(show('claude-code')).toBeNull()
    expect(show('codex')).not.toBeNull()
    act(() => root.render(null))
    // One whose servers are kept for what it is reached through.
    askSettings('connections', true)
    expect(show('claude-code', {}, 'acp:kiro')).toBeNull()
    expect(show('acp', {}, 'acp:kiro')).not.toBeNull()
    act(() => root.render(null))
    // One whose list was never read in this window.
    askSettings('connections', true)
    expect(show('claude-code')).toBeNull()
    expect(show('codex', { known: false })).toBeNull()
    expect(show('codex')).not.toBeNull()
    const cancel = [...page.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!
    act(() => cancel.click())
    expect(page.querySelector('.yl-set__add')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('lets go of the ask where there is no form for it', () => {
    shown.state = state('pi', 'Pi', { listed: false, add: false, hide: false })
    askSettings('connections', true)
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" only="pi" />))
    act(() => root.render(null))
    // Opened by hand later, and nobody asked.
    shown.state = state('codex', 'Codex', { listed: true, add: true, hide: false })
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" only="codex" />))
    expect(page.querySelector('.yl-set__add')).not.toBeNull()
    expect(page.querySelector('form')).toBeNull()
  })

  it('says what comes next as the list knows it, and promises nothing for one that failed', async () => {
    open()
    await type('Name', 'Notion')
    await type('Address or command', 'https://mcp.notion.com/mcp')
    await act(async () => page.querySelector<HTMLElement>('form [type="submit"]')!.click())
    const said = (servers: AgentMcpState['servers'], listed = true, checking = false) => {
      shown.state = {
        ...state('codex', 'Codex', { listed, add: true, hide: false }),
        servers,
        checking,
      }
      act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
      return page.querySelector('.yl-set__made')!.textContent
    }
    const mine = (more: object) => [one('Notion', { from: 'tastecode', ...more })]
    const picksUp = 'Added Notion. Running chats pick it up once they finish what they’re on.'
    expect(said([])).toBe('Added Notion.')
    expect(said(mine({ state: 'starting' }))).toBe('Added Notion.')
    expect(said(mine({ state: 'unknown' }), true, true)).toBe('Added Notion.')
    expect(said(mine({ state: 'stopped' }), true, true)).toBe('Added Notion.')
    expect(said(mine({ state: 'stopped' }))).toBe(picksUp)
    expect(said(mine({ state: 'stopped', auth: 'needed', can: { signIn: true } }))).toBe(
      'Added Notion. Sign in to use it.',
    )
    expect(said(mine({ state: 'failed' }))).toBe(
      'Added Notion, but it doesn’t work yet. Open it to see why.',
    )
    expect(said(mine({}))).toBe(picksUp)
    // Once it runs, an agent may list it by the name it gives itself.
    expect(said(mine({ name: 'Notion MCP' }))).toBe(picksUp)
    // An agent that lists none has nothing to say of it later.
    expect(said([], false)).toBe(picksUp)
  })

  it('fills in a known one, and offers none that is there already', async () => {
    shown.state = {
      ...state('codex', 'Codex', { listed: true, add: true, hide: false }),
      servers: [one('linear', { kind: 'http', detail: 'mcp.linear.app' })],
    }
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    act(() => page.querySelector<HTMLElement>('.yl-set__add')!.click())
    const known = () => [...page.querySelectorAll<HTMLElement>('.f-mcp-known__one')]
    expect(known().map((button) => button.textContent)).not.toContain('Linear')
    act(() =>
      known()
        .find((button) => button.textContent === 'Notion')!
        .click(),
    )
    const value = (label: string) => fieldIn(page, label).value
    expect([value('Name'), value('Address or command')]).toEqual([
      'Notion',
      'https://mcp.notion.com/mcp',
    ])
    expect(page.querySelector<HTMLButtonElement>('form [type="submit"]')!.disabled).toBe(false)
  })

  it('lists the first of many tools, and the rest when asked', () => {
    const tools = Array.from({ length: 40 }, (_, at) => ({ name: `tool_${at}` }))
    shown.state = {
      ...state('codex', 'Codex', { listed: true, add: true, hide: false }),
      servers: [one('many', { tools })],
    }
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    act(() => page.querySelector<HTMLElement>('.yl-set__row')!.click())
    expect(page.querySelectorAll('.f-mcp-tool')).toHaveLength(8)
    const more = page.querySelector<HTMLElement>('.f-mcp-more')!
    expect(more.textContent).toBe('32 more tools')
    act(() => more.click())
    expect(page.querySelectorAll('.f-mcp-tool')).toHaveLength(40)
  })

  it('brings its form into view: it opens at the end of a long list', () => {
    vi.useFakeTimers()
    const seen = vi.fn()
    HTMLElement.prototype.scrollIntoView = seen
    open()
    act(() => vi.advanceTimersByTime(300))
    expect(seen).toHaveBeenCalledOnce()
    vi.useRealTimers()
  })
})
