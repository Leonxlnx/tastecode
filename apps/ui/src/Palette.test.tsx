// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The highlight glides with the Web Animations API, which the test page lacks.
vi.mock('./menu', () => ({ light: () => {} }))
vi.mock('./glide', () => ({ glideHeight: () => 0 }))

const { Palette } = await import('./Palette')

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
const escape = (init: KeyboardEventInit = {}) =>
  act(() => {
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }),
    )
  })

it('closes on the first Escape, as its footer says, also with words in the field', () => {
  act(() => {
    // React overlooks a value set through the field it watches.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      field(),
      'login',
    )
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  // Nothing found here, so only the key that does something.
  expect(host.querySelector('.yl-slash__keys')?.textContent).toBe('esc Close')
  escape({ isComposing: true })
  expect(onClose).not.toHaveBeenCalled()
  escape()
  // The focus going back to where it was says so once more.
  expect(onClose).toHaveBeenCalled()
})

it('has the latest chats without those put away, which it still finds by name', () => {
  const item = (label: string, quiet?: true) => ({
    id: label,
    group: 'Chats' as const,
    label,
    icon: null,
    run: () => {},
    ...(quiet ? { quiet } : {}),
  })
  const items = [item('Archived login', true), item('Login page')]
  act(() => root.render(<Palette itemsOf={() => items} closing={false} onClose={onClose} />))
  const shown = () => [...host.querySelectorAll('.yl-pal__label')].map((one) => one.textContent)
  expect(shown()).toEqual(['Login page'])
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      field(),
      'login',
    )
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(shown()).toHaveLength(2)
})

it('leaves the rows where they are while it is open, whatever ends or begins meanwhile', () => {
  const item = (label: string) => ({
    id: label,
    group: 'Chats' as const,
    label,
    icon: null,
    run: () => {},
  })
  const render = (...labels: string[]) =>
    act(() =>
      root.render(
        <Palette key="opened" itemsOf={() => labels.map(item)} closing={false} onClose={onClose} />,
      ),
    )
  const shown = () => [...host.querySelectorAll('.yl-pal__label')].map((one) => one.textContent)
  render('One', 'Two', 'Three')
  render('New', 'Three', 'One', 'Two')
  expect(shown()).toEqual(['One', 'Two', 'Three', 'New'])
})
