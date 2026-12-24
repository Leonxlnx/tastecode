// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EffortPicker } from './EffortPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// happy-dom has no Web Animations.
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

const svg = SVGElement.prototype as unknown as Record<string, unknown>
svg['animate'] ??= proto['animate']

const SEVEN = ['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultra', 'Persistent']

let root: Root
let nd: HTMLElement
beforeEach(() => {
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
  document.body.innerHTML = ''
})

async function open(value: number, onChange: (i: number) => void = () => {}) {
  await act(async () =>
    root.render(<EffortPicker levels={SEVEN} value={value} onChange={onChange} version="6.3" />),
  )
  await act(async () => nd.querySelector<HTMLButtonElement>('.nd-effort-trigger')!.click())
  return nd.querySelector<HTMLElement>('.nd-effort')!
}

describe('the effort control as the designer made it', () => {
  it('is one slider: no second row of level names and no note under it', async () => {
    const panel = await open(6)
    expect(panel.querySelectorAll('[role="slider"]')).toHaveLength(1)
    expect(panel.querySelector('.nd-effort__names')).toBeNull()
    expect(panel.querySelector('.nd-effort__note')).toBeNull()
    expect(panel.querySelectorAll('button')).toHaveLength(0)
  })

  it('names every one of seven levels whole, on the slider and in its label', async () => {
    const panel = await open(6)
    const slider = panel.querySelector('[role="slider"]')!
    expect(slider.getAttribute('aria-valuemax')).toBe('6')
    expect(slider.getAttribute('aria-valuetext')).toBe('Persistent')
    expect(panel.querySelectorAll('.nd-effort__track > .nd-effort__tick')).toHaveLength(7)
    expect(panel.querySelector('.nd-effort__label')!.textContent).toBe('6.3 Persistent')
  })

  it('reaches every level from the keyboard', async () => {
    const seen: number[] = []
    const panel = await open(0, (i) => seen.push(i))
    const slider = panel.querySelector<HTMLElement>('[role="slider"]')!
    await act(async () => {
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(seen).toEqual([6])
  })
})

describe('the open effort control beside other controls', () => {
  it('hides a control it would touch while open, and brings it back when it closes', async () => {
    const form = document.createElement('form')
    nd.replaceWith(form)
    form.append(nd)
    const chip = document.createElement('button')
    chip.textContent = 'Creatify'
    chip.getBoundingClientRect = () =>
      ({ left: 100, right: 160, top: -10, bottom: 10, width: 60, height: 20 }) as DOMRect
    const far = document.createElement('button')
    far.getBoundingClientRect = () =>
      ({ left: 600, right: 660, top: -10, bottom: 10, width: 60, height: 20 }) as DOMRect
    form.prepend(chip, far)
    await open(2)
    expect(chip.hasAttribute('data-effort-under')).toBe(true)
    expect(far.hasAttribute('data-effort-under')).toBe(false)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(chip.hasAttribute('data-effort-under')).toBe(false)
  })
})

describe('the open effort control inside its chat box', () => {
  function inBox(left: number, width: number) {
    const box = document.createElement('div')
    box.className = 'yl-chat'
    box.getBoundingClientRect = () =>
      ({ left, right: left + width, top: 0, bottom: 150, width, height: 150 }) as DOMRect
    nd.replaceWith(box)
    box.append(nd)
  }

  it('stays inside a box wider than the slider, at full size', async () => {
    inBox(300, 260)
    const panel = await open(2)
    expect(panel.style.left).toBe('304px')
    expect(panel.style.transform).toBe('')
  })

  it('shows the whole control smaller in a box narrower than the slider', async () => {
    inBox(300, 178)
    const panel = await open(2)
    expect(panel.style.left).toBe('304px')
    const k = Number(/scale\(([\d.]+)\)/.exec(panel.style.transform)?.[1])
    expect(k).toBeCloseTo(170 / 220, 3)
    expect(304 + 220 * k).toBeLessThanOrEqual(300 + 178 - 4 + 0.01)
  })
})
