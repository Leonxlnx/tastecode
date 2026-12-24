// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSummary } from '@yolren/contracts'

vi.mock('./agents', () => ({
  useAgents: () => ({
    known: true,
    agents: [{ id: 'claude-code', name: 'Claude Code', logo: 'anthropic', accounts: [] }],
  }),
  logoFor: (agent: { id: string; logo?: string }) => `/logo/${agent.logo ?? agent.id}.svg`,
}))

vi.mock('./running', () => ({ drawRunning: () => () => {} }))

import { AgentChip } from './AgentChip'
import { listed } from './chats'

describe("the chat's agent", () => {
  let page: HTMLDivElement
  let root: Root

  beforeEach(() => {
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
  })

  afterEach(() => {
    act(() => root.unmount())
    page.remove()
  })

  it("shows the agent's own mark", () => {
    act(() => root.render(<AgentChip agent="claude-code" working={false} />))
    const logo = page.querySelector<HTMLElement>('.yl-thread__logo > .yl-logo')
    expect(logo?.style.maskImage).toContain('/logo/anthropic.svg')
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Claude Code')
    expect(page.querySelector('.yl-run')).toBeNull()
  })

  it('has its proper name and mark also while the roster is not in', () => {
    act(() => root.render(<AgentChip agent="codex" working={false} />))
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Codex')
    const logo = page.querySelector<HTMLElement>('.yl-thread__logo > .yl-logo')
    expect(logo?.style.maskImage).toContain('/logo/openai.svg')
  })

  it('says that it is at work, and leaves the sign for that to the line in the column', () => {
    act(() => root.render(<AgentChip agent="claude-code" working />))
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Claude Code is working')
    expect(page.querySelector('.yl-run')).toBeNull()
  })

  it('reaches the sidebar row with the chat', () => {
    const summary = {
      id: 'a',
      title: 'Plan',
      cwd: '',
      agent: 'codex',
      created: 1,
      updated: 2,
      state: 'running',
      unread: false,
    } satisfies ChatSummary
    expect(listed(summary).agent).toBe('codex')
  })
})
