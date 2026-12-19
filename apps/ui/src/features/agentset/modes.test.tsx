// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ultracode = {
  id: 'ultracode',
  name: 'Ultracode',
  description: 'Dynamic workflows on every task, at any effort',
}
const agent = (id: string, tiers: { id: string; name: string; description?: string }[]): Agent => ({
  id,
  name: id,
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [{ id: 'm', name: 'M', efforts: ['low', 'high'], tiers }],
})
const roster = {
  known: true,
  complete: true,
  agents: [
    agent('claude-code', [ultracode]),
    agent('codex', [{ id: 'priority', name: 'Fast' }]),
    agent('plain', []),
  ],
}
vi.mock('../../agents', () => ({ agentsNow: () => roster, logoFor: () => '' }))

const { ModeSwitch, setMode, modeTierOf } = await import('./modes')
const { tierFor, setFast } = await import('./fast')
const { modelKey } = await import('../../models')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  setMode('ultracode', false)
  setFast(false)
})

describe('a mode beside the effort', () => {
  it('is the tier a model declares that is not its fast tier', () => {
    expect(modeTierOf(modelKey('claude-code', 'm'))).toEqual(ultracode)
    expect(modeTierOf(modelKey('codex', 'm'))).toBeUndefined()
    expect(modeTierOf(modelKey('plain', 'm'))).toBeUndefined()
  })

  it('sends the mode’s tier only while its switch is on, whatever the effort', () => {
    const key = modelKey('claude-code', 'm')
    expect(tierFor(key)).toEqual({})
    setMode('ultracode', true)
    expect(tierFor(key)).toEqual({ tier: 'ultracode' })
    // Another agent's model without the mode is not sent on it.
    expect(tierFor(modelKey('plain', 'm'))).toEqual({})
    setFast(true)
    expect(tierFor(modelKey('codex', 'm'))).toEqual({ tier: 'priority' })
  })

  it('shows a switch with the mode’s own name and words, and nothing without one', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(<ModeSwitch value={modelKey('claude-code', 'm')} />))
    const button = host.querySelector('button')!
    expect(button.textContent).toBe('Ultracode')
    expect(button.title).toBe('Ultracode: Dynamic workflows on every task, at any effort')
    expect(button.getAttribute('aria-pressed')).toBe('false')
    act(() => button.click())
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(tierFor(modelKey('claude-code', 'm'))).toEqual({ tier: 'ultracode' })
    act(() => root.render(<ModeSwitch value={modelKey('plain', 'm')} />))
    expect(host.querySelector('button')).toBeNull()
    act(() => root.unmount())
  })
})
