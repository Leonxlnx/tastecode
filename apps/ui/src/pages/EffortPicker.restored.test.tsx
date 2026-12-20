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

const SEVEN = ['Low', 'Medium', 'High', 'XHigh', 'Max', 'Ultra', 'Persistent']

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
