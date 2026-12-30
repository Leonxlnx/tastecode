// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The highlight glides with the Web Animations API, which the test page lacks.
vi.mock('./menu', () => ({ light: () => {} }))
vi.mock('./glide', () => ({ glideHeight: () => 0 }))

const { Palette } = await import('./Palette')
type PaletteItem = import('./Palette').PaletteItem
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const onClose = vi.fn()

beforeEach(() => {
  onClose.mockClear()
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<Palette itemsOf={() => []} closing={false} onClose={onClose} />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const field = () => host.querySelector<HTMLInputElement>('.yl-mp__input')!
const type = (words: string) =>
  act(() => {
    // React overlooks a value set through the field it watches.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), words)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
const escape = (init: KeyboardEventInit = {}) =>
  act(() => {
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }),
    )
  })

it('closes on the first Escape, as its footer says, also with words in the field', () => {
  type('login')
  expect(host.querySelector('.yl-slash__keys')?.textContent).toContain('esc Close')
  escape({ isComposing: true })
  expect(onClose).not.toHaveBeenCalled()
  escape()
  // The focus going back to where it was says so once more.
  expect(onClose).toHaveBeenCalled()
})

it('says that it searches while the messages are looked through, not that nothing matches', async () => {
  vi.useFakeTimers()
  try {
    const asked: { words: string; answer: (found: PaletteItem[] | Error) => void }[] = []
    const findMessages = (words: string) =>
      new Promise<PaletteItem[]>((ok, no) =>
        asked.push({ words, answer: (found) => (found instanceof Error ? no(found) : ok(found)) }),
      )
    act(() =>
      root.render(
        <Palette
          itemsOf={() => []}
          findMessages={findMessages}
          closing={false}
          onClose={onClose}
        />,
      ),
    )
    const said = () => host.querySelector('.yl-mp__empty')?.textContent
    const answer = async (found: PaletteItem[] | Error) => {
      await act(async () => vi.advanceTimersByTime(1000))
      await act(async () => asked.at(-1)!.answer(found))
    }
    type('redirect')
    expect(said()).toBe('Searching…')
    await answer([])
    expect(said()).toBe('Nothing matches “redirect”')
    // More of the same words can't find more.
    type('redirects')
    expect(said()).toBe('Nothing matches “redirects”')
    type('login')
    expect(said()).toBe('Searching…')
    await answer([
      { id: 'm1', group: 'Messages', label: 'the login page', icon: null, run: () => {} },
    ])
    expect(said()).toBeUndefined()
    expect(host.querySelector('.yl-pal__label')?.textContent).toBe('the login page')
    // A search that failed is over, too.
    type('router')
    await answer(new Error('not connected'))
    expect(said()).toBe('Nothing matches “router”')
  } finally {
    vi.useRealTimers()
  }
})
