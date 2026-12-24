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

import { WorkingChip, WorkingMark } from './WorkingMark'
import { listed } from './chats'

describe('the working agent', () => {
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
    act(() => root.render(<WorkingMark agent="claude-code" />))
    const logo = page.querySelector<HTMLElement>('.yl-working > .yl-logo')
    expect(logo?.style.maskImage).toContain('/logo/anthropic.svg')
  })

  it("names the agent in the chat's header, for the eye and for a screen reader", () => {
    act(() => root.render(<WorkingChip agent="claude-code" />))
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Claude Code is working')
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
