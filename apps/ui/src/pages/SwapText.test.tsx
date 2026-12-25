// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { styleFiles } from '../features/themes/css-tokens.test-support'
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

describe('a long text', () => {
  const pace = async (from: string, to: string) => {
    await act(async () => root.render(<SwapText text={from} />))
    await act(async () => root.render(<SwapText text={to} />))
    return parseFloat(
      page.querySelector<HTMLElement>('.nd-swap')!.style.getPropertyValue('--yl-swap-step'),
    )
  }

  it('swaps as fast as a short one: its letters set off closer together', async () => {
    const title = 'A chat with a very long title '.repeat(6)
    expect((await pace(title, 'Another chat')) * title.length).toBeLessThanOrEqual(441)
    await act(async () => new Promise((done) => setTimeout(done, 1000)))
    // Nothing of the old title is left on the new one.
    expect(page.querySelectorAll('.nd-swap__word')).toHaveLength(1)
    expect(page.querySelector('.nd-swap__word')!.textContent).toBe('Another chat')
  })

  it('and a short label keeps its pace', async () => {
    expect(await pace('Low', 'Extra high')).toBe(22)
  })
})

describe('with less motion', () => {
  afterEach(() => vi.restoreAllMocks())

  it('puts the new word in the old one’s place at once: the two never stand over each other', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
    await act(async () => root.render(<SwapText text="Choose model" />))
    await act(async () => root.render(<SwapText text="Opus" />))
    expect(page.querySelectorAll('.nd-swap__word')).toHaveLength(1)
    expect(shown()).toEqual(['Opus'])
  })
})

// Every letter on the move is a layer the browser draws anew in every frame.
describe('letters that show nothing', () => {
  const moving = (word: string) =>
    [...page.querySelectorAll(`${word} .nd-swap__ch:not([data-unseen])`)]
      .map((letter) => letter.textContent)
      .join('')

  it('keep still: a space, and what lies past the end of the place', async () => {
    const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft')!
    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
      configurable: true,
      get(this: HTMLElement) {
        return 10 * [...(this.parentElement?.children ?? [])].indexOf(this)
      },
    })
    try {
      await act(async () => root.render(<SwapText text="an old long name" room={80} />))
      await act(async () => root.render(<SwapText text="the new long name" room={80} />))
      expect(moving('[data-out]')).toBe('anoldl')
      expect(moving('.nd-swap__word:not([data-out])')).toBe('thenew')
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetLeft', had)
    }
    expect(styleFiles().find((sheet) => sheet.name === 'desktop.css')!.css).toMatch(
      /\.nd-swap__ch\[data-unseen\] \{\s*animation: none !important;/,
    )
  })

  it('move where the whole word shows, the spaces aside', async () => {
    await act(async () => root.render(<SwapText text="Low" />))
    await act(async () => root.render(<SwapText text="Extra high" />))
    expect(moving('.nd-swap__word:not([data-out])')).toBe('Extrahigh')
  })
})
