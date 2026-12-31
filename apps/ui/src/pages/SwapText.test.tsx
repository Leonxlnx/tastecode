// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

it('goes to the width its place shows of it, not past it', async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, this.classList.contains('nd-swap__measure') ? 138 : 62, 20)
    })
  const style = document.createElement('style')
  style.textContent = '.nd-swap { max-width: 62px }'
  document.head.append(style)
  await act(async () => root.render(<SwapText text="Ultracode" />))
  await act(async () => root.render(<SwapText text="Ultracode · Extra high" />))
  expect(page.querySelector<HTMLElement>('.nd-swap')!.style.width).toBe('62px')
  style.remove()
  rect.mockRestore()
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

describe('which side a word is held on', () => {
  // happy-dom lays nothing out: `grows` says what the box does with the width it is given.
  const swap = async (grows: 'left' | 'right' | 'not' | 'late') => {
    const real = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const letters = this.querySelector('.nd-swap__ch') ? this.textContent!.length : 0
      if (this.classList.contains('nd-swap__measure')) return new DOMRect(0, 0, letters * 8, 20)
      // At rest the model's name is as wide as the word in it, whatever width it is given.
      const held = grows === 'not' || (grows === 'late' && this.dataset['easing'] === undefined)
      const width = held ? 40 : parseFloat(this.style.width) || 40
      return new DOMRect(grows === 'left' || grows === 'late' ? 200 - width : 100, 0, width, 20)
    }
    try {
      await act(async () => root.render(<SwapText text="Plan" />))
      await act(async () => root.render(<SwapText text="Release notes" />))
      return page.querySelector<HTMLElement>('.nd-swap')!.dataset['anchor']
    } finally {
      HTMLElement.prototype.getBoundingClientRect = real
    }
  }

  it('is the right one only for a box that grows to the left', async () => {
    expect(await swap('left')).toBe('end')
  })

  // The model's name in the chat box: held on the left, a longer one slid in from the right, cut.
  it('is the right one for a box that grows to the left only once it eases', async () => {
    expect(await swap('late')).toBe('end')
  })

  // A tab's title: held on the right, the old one jumped across the tab before it rolled away.
  it('is the left one for a box with no room to grow', async () => {
    expect(await swap('not')).toBeUndefined()
  })
})

it('shows one word at a time with reduced motion', () => {
  const css = readFileSync(resolve(import.meta.dirname, '../styles/swap-text.css'), 'utf8')
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  expect(reduced).toMatch(/\.nd-swap__word\[data-out\]\s*\{\s*visibility:\s*hidden/)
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

  it('are what a person sees as one, an emoji of several parts too', async () => {
    await act(async () => root.render(<SwapText text="👩‍👩‍👧 Trip" />))
    const word = page.querySelector('.nd-swap__word')!
    expect([...word.children].map((ch) => ch.textContent)).toEqual(['👩‍👩‍👧', ' ', 'T', 'r', 'i', 'p'])
  })

  it('move where the whole word shows, the spaces aside', async () => {
    await act(async () => root.render(<SwapText text="Low" />))
    await act(async () => root.render(<SwapText text="Extra high" />))
    expect(moving('.nd-swap__word:not([data-out])')).toBe('Extrahigh')
  })
})
