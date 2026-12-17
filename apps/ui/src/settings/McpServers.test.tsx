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

const shown = vi.hoisted(() => ({ state: null as AgentMcpState | null }))
vi.mock('../features/mcp/store', async (original) => ({
  ...(await original<object>()),
  useAgentMcp: () => shown.state,
  watchMcp: () => {},
  unwatchMcp: () => {},
}))

const { McpServers } = await import('./McpServers')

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
    expect(page.textContent).toContain('Pi can’t use MCP servers.')
    expect(page.textContent).not.toContain('No MCP servers yet.')
    expect(page.textContent).not.toContain('can’t be shown here')
  })

  it('keeps "No MCP servers yet." for an agent that can add them', () => {
    shown.state = state('codex', 'Codex', { listed: true, add: true, hide: true })
    act(() => root.render(<McpServers cwd="E:/repo" project="repo" />))
    expect(page.textContent).toContain('No MCP servers yet.')
  })
})
