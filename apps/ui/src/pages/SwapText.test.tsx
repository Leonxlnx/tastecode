// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EffortPicker } from './EffortPicker'
import { SwapText } from './SwapText'

let page: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

/** What a word shows: its letters, the old word's leaving ones left out. */
const shown = () =>
  [...page.querySelectorAll('.nd-swap__word:not([data-out])')].map((word) => word.textContent)

// The shell agent's crash: "text is not iterable" right after a send, when a chat's effort
// wasn't one of the picker's levels and the picker was handed no word for it.
describe('a word that isn’t there', () => {
  it('draws no letters instead of throwing, and swaps in and out of a real word', async () => {
    const missing = undefined as unknown as string
    await act(async () => root.render(<SwapText text={missing} />))
    expect(shown()).toEqual([''])
    await act(async () => root.render(<SwapText text="High" />))
    expect(shown()).toEqual(['High'])
    await act(async () => root.render(<SwapText text={missing} />))
    expect(shown()).toEqual([''])
  })

  it('keeps the effort picker drawn for a level it doesn’t list', async () => {
    const levels = ['Low', 'Medium', 'High']
    await act(async () =>
      root.render(<EffortPicker levels={levels} value={-1} onChange={() => {}} version="5" />),
    )
    expect(page.querySelector('.nd-effort-trigger')).not.toBeNull()
    await act(async () =>
      root.render(<EffortPicker levels={levels} value={2} onChange={() => {}} version="5" />),
    )
    expect(shown()).toContain('High')
  })
})
