// @vitest-environment happy-dom
import type { ChatSummary } from '@yolren/contracts'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./store', async (actual) => ({
  ...(await actual<typeof import('./store')>()),
  useSummary: (id: string) => (id ? { id, title: `Chat ${id}` } : undefined),
}))

import { BesideRow } from './BesideRow'

const chat = (over: Partial<ChatSummary> = {}): ChatSummary => ({
  id: 'a',
  title: 'A',
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  ...over,
})

afterEach(cleanup)

describe('another chat that changes files in the same folder', () => {
  it('is named while the agent works, and opens', () => {
    const onOpen = vi.fn()
    const { container, rerender } = render(
      <BesideRow chat={chat({ state: 'running', beside: ['b', 'c'] })} onOpen={onOpen} />,
    )
    expect(screen.getByRole('status').textContent).toContain(
      'Also changing files in this folder: Chat b and 1 more',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(onOpen).toHaveBeenCalledWith('b')
    rerender(<BesideRow chat={chat({ state: 'running' })} onOpen={onOpen} />)
    expect(container.firstElementChild?.hasAttribute('data-open')).toBe(false)
  })

  it('takes no room in a chat with nobody beside it', () => {
    const { container } = render(<BesideRow chat={chat({ state: 'running' })} onOpen={() => {}} />)
    expect(container.textContent).toBe('')
  })
})
