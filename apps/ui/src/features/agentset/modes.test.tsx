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

const { setMode, modeTierOf } = await import('./modes')
const { EffortPicker } = await import('../../pages/EffortPicker')
const { tierFor, setFast } = await import('./fast')
const { modelKey } = await import('../../models')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  setMode('ultracode', false)
  setFast(false)
})

describe('a switch flipped in another window', () => {
  it('is flipped in this one too', () => {
    const elsewhere = (key: string, value: string) => {
      localStorage.setItem(key, value)
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
    }
    elsewhere('yolren.models.fast', 'on')
    expect(tierFor(modelKey('codex', 'm'))).toEqual({ tier: 'priority' })
    elsewhere('yolren.models.modes', '["ultracode"]')
    expect(tierFor(modelKey('claude-code', 'm'))).toEqual({ tier: 'ultracode' })
  })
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

  it('lives inside the effort control: a switch row under the slider, the chip says so while on', async () => {
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>
    proto['getAnimations'] ??= () => []
    proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {} })
    const nd = document.createElement('div')
    nd.className = 'nd'
    const row = document.createElement('div')
    row.className = 'nd-model'
    nd.append(row)
    document.body.append(nd)
    const root = createRoot(row)
    const picker = (key: string) => (
      <EffortPicker
        levels={['Low', 'High']}
        value={1}
        onChange={() => {}}
        version="5.5"
        mode={key}
      />
    )
    await act(async () => root.render(picker(modelKey('claude-code', 'm'))))
    const chip = row.querySelector<HTMLButtonElement>('.nd-effort-trigger')!
    expect(chip.getAttribute('aria-label')).toBe('Effort: High')
    // Nothing of the mode stands in the bar itself.
    expect(row.textContent).not.toContain('Ultracode')
    await act(async () => chip.click())
    const sw = nd.querySelector<HTMLButtonElement>('.nd-effort [role="switch"]')!
    expect(sw.textContent).toBe('Ultracode')
    expect(sw.title).toBe('Dynamic workflows on every task, at any effort')
    expect(sw.getAttribute('aria-checked')).toBe('false')
    await act(async () => sw.click())
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect(tierFor(modelKey('claude-code', 'm'))).toEqual({ tier: 'ultracode' })
    expect(chip.getAttribute('aria-label')).toBe('Effort: High, Ultracode on')
    expect(chip.hasAttribute('data-mode')).toBe(true)
    await act(async () => root.unmount())
    // A model without the mode has no switch row.
    const again = createRoot(row)
    await act(async () => again.render(picker(modelKey('plain', 'm'))))
    await act(async () => row.querySelector<HTMLButtonElement>('.nd-effort-trigger')!.click())
    expect(nd.querySelector('.nd-effort [role="switch"]')).toBeNull()
    await act(async () => again.unmount())
    nd.remove()
  })
})
