// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EffortPicker } from './EffortPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// happy-dom has no Web Animations.
const proto = Element.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  finish: () => {},
  addEventListener: () => {},
  onfinish: null,
})

let root: Root
let row: HTMLElement
beforeEach(() => {
  const nd = document.createElement('div')
  nd.className = 'nd'
  row = document.createElement('div')
  row.className = 'nd-model'
  nd.append(row)
  document.body.append(nd)
  root = createRoot(row)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

describe('the effort picker over the model row', () => {
  it('marks the row itself while it covers the trigger, and unmarks it on unmount', async () => {
    await act(async () =>
      root.render(
        <EffortPicker levels={['Low', 'High']} value={1} onChange={() => {}} version="" />,
      ),
    )
    expect(row.hasAttribute('data-effort-covered')).toBe(false)
    await act(async () => row.querySelector<HTMLButtonElement>('.nd-effort-trigger')!.click())
    expect(row.hasAttribute('data-effort-covered')).toBe(true)
    await act(async () => root.unmount())
    expect(row.hasAttribute('data-effort-covered')).toBe(false)
    root = createRoot(row)
  })

  it('gives the focus back after Escape, unless it has gone elsewhere while the slider closed', async () => {
    const box = document.createElement('textarea')
    document.body.append(box)
    await act(async () =>
      root.render(
        <EffortPicker levels={['Low', 'High']} value={1} onChange={() => {}} version="" />,
      ),
    )
    const trigger = row.querySelector<HTMLButtonElement>('.nd-effort-trigger')!
    const escape = () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    await act(async () => trigger.click())
    expect(document.activeElement).not.toBe(trigger)
    await act(async () => escape())
    expect(document.activeElement).toBe(trigger)

    await act(async () => trigger.click())
    await act(async () => {
      escape()
      box.focus()
    })
    expect(row.hasAttribute('data-effort-covered')).toBe(false)
    expect(document.activeElement).toBe(box)
  })

  it('fades the row by that mark, not by a :has() rule (one made every insertion on a long page cost ~90 ms)', () => {
    const css = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles/effort.css'),
      'utf8',
    )
    expect(css).toContain('.nd-model[data-effort-covered] > *')
    expect(css).not.toContain(':has(')
  })
})
