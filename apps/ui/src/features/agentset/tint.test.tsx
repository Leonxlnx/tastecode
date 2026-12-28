// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const model = (id: string, family?: string) => ({
  id,
  name: id,
  efforts: [],
  ...(family ? { family } : {}),
})
const agent: Agent = {
  id: 'one',
  name: 'One',
  installed: true,
  active: 'default',
  chosen: 'default',
  accounts: [{ id: 'default', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  models: [model('big-2', 'big'), model('mid-2', 'mid'), model('big-1', 'big'), model('small')],
}
vi.mock('../../agents', () => ({
  agentsNow: () => ({ known: true, complete: true, agents: [agent] }),
  logoFor: () => '',
}))

const { setTint, wornBy } = await import('./tint')
const { TintChoice } = await import('./TintChoice')
const { modelKey } = await import('../../models')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}

describe('the model picker’s colour', () => {
  it('is worn by every model alike, and ink is none', () => {
    expect(wornBy(modelKey('one', 'big-2'), 'violet')).toBe('violet')
    expect(wornBy(undefined, 'teal')).toBe('teal')
    expect(wornBy(modelKey('one', 'big-2'), 'ink')).toBeUndefined()
  })

  it('is one for each family when asked, the older of a family like its newest', () => {
    const worn = (id: string) => wornBy(modelKey('one', id), 'each')
    expect(new Set([worn('big-2'), worn('mid-2'), worn('small')]).size).toBe(3)
    expect(worn('big-1')).toBe(worn('big-2'))
    // A model the agent no longer lists still gets one.
    expect(worn('gone')).toBeDefined()
  })

  describe('in Settings', () => {
    let host: HTMLElement
    let root: Root
    const radios = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    const chosen = () =>
      radios()
        .filter((one) => one.getAttribute('aria-checked') === 'true')
        .map((one) => one.getAttribute('aria-label'))

    beforeEach(async () => {
      setTint('violet')
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => root.render(<TintChoice />))
    })
    afterEach(async () => {
      await act(async () => root.unmount())
      host.remove()
    })

    it('is picked with a click or the arrow keys, and kept', async () => {
      expect(chosen()).toEqual(['Violet'])
      await act(async () => radios()[2]!.click())
      expect(chosen()).toEqual(['Blue'])
      expect(localStorage.getItem('yolren.models.tint')).toBe('blue')
      const press = (key: string) =>
        act(
          async () =>
            void document.activeElement!.dispatchEvent(
              new KeyboardEvent('keydown', { key, bubbles: true }),
            ),
        )
      radios()[0]!.focus()
      await act(async () => radios()[0]!.click())
      await press('ArrowLeft')
      expect(chosen()).toEqual(['One for each model'])
      expect(document.activeElement).toBe(radios().at(-1))
    })

    it('follows a choice made in another window', async () => {
      localStorage.setItem('yolren.models.tint', 'rose')
      await act(
        async () =>
          void window.dispatchEvent(
            new StorageEvent('storage', { key: 'yolren.models.tint', newValue: 'rose' }),
          ),
      )
      expect(chosen()).toEqual(['Rose'])
    })
  })
})
