// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Agent, AgentLimit } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as agents from '../../agents'
import { StatusBand } from '../../OverCards'
import { Settings } from '../../Settings'
import { setLimitDisplay, showLimit } from './limitDisplay'

vi.mock('../../Tip', () => ({ Tip: () => null }))
// happy-dom animates nothing.
Element.prototype.animate ??= () => ({ finished: Promise.resolve() }) as unknown as Animation

const weekly: AgentLimit = { id: 'week', kind: 'week', label: 'Weekly', percent: 84 }
const agent: Agent = {
  id: 'example',
  name: 'Example',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [
    {
      id: 'default',
      builtIn: true,
      signedIn: true,
      standing: 'ready',
      limits: [{ id: 'session', kind: 'session', label: 'Session', percent: 12 }, weekly],
    },
  ],
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  setLimitDisplay('used')
  localStorage.clear()
})

describe('plan limit display', () => {
  it('updates the status rings and agent bars without changing which limit is tightest', () => {
    vi.spyOn(agents, 'useAgents').mockReturnValue({ known: true, complete: true, agents: [agent] })
    render(
      <>
        <Settings onClose={() => {}} />
        <StatusBand agent={agent.id} account="default" info={null} onClose={() => {}} />
      </>,
    )
    expect(screen.getByRole('radio', { name: 'Used', checked: true })).toBeTruthy()
    const ring = screen.getByTitle('Weekly: 84% used.')
    expect(ring.hasAttribute('data-high')).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: 'Remaining' }))
    expect(localStorage.getItem('yolren.usage.limitDisplay')).toBe('remaining')
    expect(screen.getByTitle('Weekly: 16% left.')).toBe(ring)
    expect(ring.querySelector('circle + circle')?.getAttribute('style')).toContain('16 100')
    expect(ring.hasAttribute('data-high')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Agents' }))
    fireEvent.click(screen.getByRole('button', { name: /16% left · Weekly/ }))
    const bar = screen.getByRole('progressbar', { name: 'Example, Weekly' })
    expect(bar.getAttribute('aria-valuenow')).toBe('16')
    expect(bar.getAttribute('aria-valuetext')).toBe('16% left')
    expect(bar.querySelector<HTMLElement>('.yl-limit__fill')?.style.width).toBe('16%')
    expect(bar.closest('.yl-limit')?.hasAttribute('data-high')).toBe(true)
    expect(screen.getByText('88% left').closest('.yl-limit')?.hasAttribute('data-high')).toBe(false)

    localStorage.removeItem('yolren.usage.limitDisplay')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'yolren.usage.limitDisplay' }))
    })
    expect(bar.getAttribute('aria-valuetext')).toBe('84% used')
    expect(screen.getByTitle('Weekly: 84% used.')).toBe(ring)
  })

  it('shows the full and empty ends of a limit and keeps the warning at 80% used', () => {
    for (const used of [0, 79, 80, 100]) {
      const limit = { ...weekly, percent: used }
      expect(showLimit(limit, 'used')).toMatchObject({ percent: used, high: used >= 80 })
      expect(showLimit(limit, 'remaining')).toMatchObject({ percent: 100 - used, high: used >= 80 })
    }
  })
})
