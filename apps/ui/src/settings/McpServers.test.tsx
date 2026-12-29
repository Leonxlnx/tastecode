// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
}))
vi.mock('../features/mcp/store', async (original) => ({
  ...(await original<object>()),
  useAgentMcp: () => shown.state,
  serverDo: async (_agent: string, _cwd: string, _server: string, action: string) => {
    shown.asked.push(action)
    return { ok: true }
  },
  watchMcp: () => {},
  unwatchMcp: () => {},
}))

const { McpServers } = await import('./McpServers')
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

describe('Settings › Connections: an agent without MCP', () => {
  it('says the agent takes no MCP servers instead of "none yet" and servers it cannot show', () => {
    shown.state = state('pi', 'Pi', { listed: false, add: false, hide: false })
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    expect(page.textContent).toContain('Pi can’t use connections')
    expect(page.textContent).not.toContain('Nothing connected yet')
    expect(page.textContent).not.toContain('can’t be shown here')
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
