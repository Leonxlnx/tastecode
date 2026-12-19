// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSkillsState } from '@yolren/contracts'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const shown = vi.hoisted(() => ({ state: null as AgentSkillsState | null }))
vi.mock('../features/mcp/store', async (original) => ({
  ...(await original<object>()),
  useAgentSkills: () => shown.state,
  watchSkills: () => {},
  unwatchSkills: () => {},
}))

const { SkillList } = await import('./SkillList')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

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

describe('Settings › Skills on a first start', () => {
  it('asks for a project first when there is none, not to pick one in the sidebar', () => {
    shown.state = {
      agents: [{ id: 'codex', name: 'Codex' }],
      agentsKnown: true,
      agent: 'codex',
      cwd: '',
      known: false,
      loading: false,
      listed: true,
      can: { toggle: true, install: true },
      picker: true,
      skills: [],
      included: [],
      problems: [],
    } as unknown as AgentSkillsState
    act(() => root.render(<SkillList cwd="" project={null} />))
    expect(page.textContent).toContain('Open a project first.')
    expect(page.textContent).not.toContain('in the sidebar')
  })
})
