// @vitest-environment happy-dom
import type { Agent } from '@yolren/contracts'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
    agent('sol', [{ id: 'ultrafast', name: 'Ultrafast' }]),
  ],
}
vi.mock('../../agents', () => ({ agentsNow: () => roster, logoFor: () => '' }))

const { setMode, modeTierOf, useEffortScale } = await import('./modes')
const { EffortPicker } = await import('../../pages/EffortPicker')
const { tierFor, setFast } = await import('./fast')
const { keepLevelUnder, modelKey } = await import('../../models')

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

  describe('holding the slider’s left edge', () => {
    const key = modelKey('claude-code', 'm')
    let level = 1
    let nd: HTMLElement
    let root: ReturnType<typeof createRoot>

    const point = (type: string, clientX: number) =>
      act(async () => {
        nd.querySelector('.nd-effort__track')!.dispatchEvent(
          new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
        )
      })
    const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
    const on = () => tierFor(key).tier === 'ultracode'

    beforeEach(async () => {
      vi.useFakeTimers()
      const proto = Element.prototype as unknown as Record<string, unknown>
      proto['getAnimations'] ??= () => []
      proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {} })
      level = 1
      nd = document.createElement('div')
      nd.className = 'nd'
      const row = document.createElement('div')
      row.className = 'nd-model'
      nd.append(row)
      document.body.append(nd)
      root = createRoot(row)
      const Picker = () => {
        const [value, setValue] = useState(level)
        level = value
        return (
          <EffortPicker
            levels={['Low', 'High']}
            value={value}
            onChange={setValue}
            version="5.5"
            mode={key}
          />
        )
      }
      await act(async () => root.render(<Picker />))
      await act(async () => row.querySelector<HTMLButtonElement>('.nd-effort-trigger')!.click())
    })
    afterEach(async () => {
      await act(async () => root.unmount())
      nd.remove()
      vi.useRealTimers()
    })

    it('turns the mode on once the pill is full and gives back the level it started from', async () => {
      await point('pointerdown', 8)
      expect(level).toBe(0)
      await pass(600)
      expect(on()).toBe(false)
      await pass(700)
      expect(on()).toBe(true)
      expect(level).toBe(1)
      // Still held: once per hold, it does not go on to flip back.
      await pass(3000)
      expect(on()).toBe(true)
      await point('pointerup', 8)
      expect(level).toBe(1)
      // Held again, it turns the mode off.
      await point('pointerdown', 8)
      await pass(1300)
      expect(on()).toBe(false)
      expect(level).toBe(1)
    })

    it('does nothing when let go early or dragged off the edge', async () => {
      await point('pointerdown', 8)
      await pass(700)
      await point('pointerup', 8)
      await pass(2000)
      expect(on()).toBe(false)
      expect(level).toBe(0)
      await point('pointerdown', 8)
      await pass(700)
      await point('pointermove', 200)
      await pass(2000)
      expect(on()).toBe(false)
      expect(level).toBe(1)
    })

    it('is dropped when the control closes under it', async () => {
      await point('pointerdown', 8)
      await pass(700)
      await act(async () => void window.dispatchEvent(new Event('blur')))
      await pass(2000)
      expect(on()).toBe(false)
    })
  })
})

describe('Persistent, an effort that is a mode of its own', () => {
  let effort = 'high'
  let nd: HTMLElement
  let root: ReturnType<typeof createRoot>

  const chip = () => nd.querySelector<HTMLButtonElement>('.nd-effort-trigger')!
  const pill = () => nd.querySelector<HTMLButtonElement>('.nd-effort [role="switch"]')
  const slider = () => nd.querySelector<HTMLElement>('.nd-effort__track')!
  const isEmpty = () => nd.querySelector('.nd-effort__slider')!.hasAttribute('data-empty')
  const point = (type: string, clientX: number) =>
    act(async () => {
      slider().dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
      )
    })
  const hold = async () => {
    await point('pointerdown', 8)
    await act(async () => vi.advanceTimersByTimeAsync(1300))
    await point('pointerup', 8)
  }
  const show = async (from: string, id = 'codex', chat?: string) => {
    effort = from
    const Box = () => {
      const [now, setNow] = useState(from)
      const scale = useEffortScale(
        {
          id: modelKey(id, 'm'),
          model: 'm',
          name: 'M',
          efforts: ['low', 'high', 'ultra', 'persistent'],
          effort: 'high',
        },
        now,
        (next) => setNow((effort = next)),
        chat,
      )
      return (
        <EffortPicker
          levels={scale.levels}
          value={scale.at}
          onChange={scale.choose}
          version="6.3"
          mode={modelKey(id, 'm')}
          effortMode={scale.mode}
        />
      )
    }
    await act(async () => root.render(<Box />))
    if (!pill()) await act(async () => chip().click())
  }

  beforeEach(() => {
    vi.useFakeTimers()
    const proto = Element.prototype as unknown as Record<string, unknown>
    proto['getAnimations'] ??= () => []
    proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {} })
    keepLevelUnder('')
    nd = document.createElement('div')
    nd.className = 'nd'
    const row = document.createElement('div')
    row.className = 'nd-model'
    nd.append(row)
    document.body.append(nd)
    root = createRoot(row)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    nd.remove()
    vi.useRealTimers()
  })

  it('is off the slider, and a hold on its left edge turns it on and off over the level', async () => {
    await show('high')
    expect(slider().getAttribute('aria-valuemax')).toBe('2')
    expect(pill()!.textContent).toBe('Persistent')
    await hold()
    expect(effort).toBe('persistent')
    expect(pill()!.getAttribute('aria-checked')).toBe('true')
    // It runs in the level's place: no level on the chip, none on the slider.
    expect(chip().getAttribute('aria-label')).toBe('Effort: Persistent')
    expect(slider().getAttribute('aria-valuetext')).toBe('Persistent')
    expect(isEmpty()).toBe(true)
    await hold()
    expect(effort).toBe('high')
    expect(chip().getAttribute('aria-label')).toBe('Effort: high')
    expect(slider().getAttribute('aria-valuetext')).toBe('high')
    expect(isEmpty()).toBe(false)
  })

  it('gives way to a level picked on the slider, the one before it or its lowest too', async () => {
    await show('high')
    for (const [x, level] of [
      [210, 'ultra'],
      [110, 'high'],
      [110, 'high'],
      [8, 'low'],
    ] as const) {
      await act(async () => pill()!.click())
      expect(effort).toBe('persistent')
      await point('pointerdown', x)
      await point('pointerup', x)
      expect(effort).toBe(level)
      expect(pill()!.getAttribute('aria-checked')).toBe('false')
      expect(isEmpty()).toBe(false)
    }
  })

  it('stays on when the hold that turns it off is let go early', async () => {
    await show('high')
    await act(async () => pill()!.click())
    await point('pointerdown', 8)
    expect(isEmpty()).toBe(false)
    await act(async () => vi.advanceTimersByTimeAsync(700))
    await point('pointerup', 8)
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(effort).toBe('persistent')
    expect(isEmpty()).toBe(true)
  })

  it('brings its level back on the first arrow key', async () => {
    await show('high')
    await act(async () => pill()!.click())
    const press = () =>
      act(async () => {
        slider().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
    await press()
    expect(effort).toBe('high')
    await press()
    expect(effort).toBe('ultra')
  })

  it("gives a chat its own level back, not another chat's", async () => {
    await show('high', 'codex', 'a')
    await act(async () => pill()!.click())
    await show('low', 'codex', 'b')
    await act(async () => pill()!.click())
    await show('persistent', 'codex', 'a')
    await act(async () => pill()!.click())
    expect(effort).toBe('high')
  })

  it('opens a chat already on it with the switch on and no level', async () => {
    await show('persistent')
    expect(pill()!.getAttribute('aria-checked')).toBe('true')
    expect(isEmpty()).toBe(true)
    await act(async () => pill()!.click())
    expect(effort).toBe('high')
  })

  it('stays the last level where a tier of the model has the switch', async () => {
    await show('high', 'sol')
    expect(pill()!.textContent).toBe('Ultrafast')
    expect(slider().getAttribute('aria-valuemax')).toBe('3')
  })
})
