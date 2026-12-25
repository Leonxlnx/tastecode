// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Fold, FoldEach } from './Fold'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

const show = (error: string) =>
  act(async () => root.render(<Fold>{error && <p role="alert">{error}</p>}</Fold>))
const fold = () => host.querySelector<HTMLElement>('.yl-room')

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('draws nothing while there is nothing, and opens for what comes', async () => {
  await show('')
  expect(host.innerHTML).toBe('')
  await show('No room')
  expect(fold()!.hasAttribute('data-open')).toBe(true)
  expect(fold()!.hasAttribute('data-still')).toBe(false)
  expect(fold()!.textContent).toBe('No room')
})

it('closes with its last words in it, inert, and is gone after that', async () => {
  await show('')
  await show('No room')
  await show('')
  expect(fold()!.hasAttribute('data-open')).toBe(false)
  expect(fold()!.inert).toBe(true)
  expect(fold()!.textContent).toBe('No room')
  await act(async () => vi.advanceTimersByTime(220))
  expect(host.innerHTML).toBe('')
})

it('is simply there when it comes up with its place, and moves from then on', async () => {
  await show('Already wrong')
  expect(fold()!.hasAttribute('data-still')).toBe(true)
  await show('')
  await act(async () => vi.advanceTimersByTime(220))
  await show('Wrong again')
  expect(fold()!.hasAttribute('data-still')).toBe(false)
})

it('says new words in the same place without folding', async () => {
  await show('One')
  const place = fold()
  await show('Two')
  expect(fold()).toBe(place)
  expect(place!.textContent).toBe('Two')
})

describe('a list’s rows', () => {
  const list = (...names: string[]) =>
    act(async () =>
      root.render(
        <FoldEach items={names} keyOf={(name) => name}>
          {(name) => <button>{name}</button>}
        </FoldEach>,
      ),
    )
  const rows = () =>
    [...host.querySelectorAll<HTMLElement>('.yl-room')].map((row) => ({
      text: row.textContent,
      open: row.hasAttribute('data-open'),
      still: row.hasAttribute('data-still'),
    }))

  it('are there with the list, and a new one opens its place', async () => {
    await list('a', 'c')
    await list('a', 'b', 'c')
    expect(rows()).toEqual([
      { text: 'a', open: true, still: true },
      { text: 'b', open: true, still: false },
      { text: 'c', open: true, still: true },
    ])
  })

  it('close where they were when they go, and cannot be pressed meanwhile', async () => {
    await list('a', 'b', 'c')
    await list('a', 'c')
    expect(rows().map((row) => row.open)).toEqual([true, false, true])
    expect(host.querySelectorAll<HTMLElement>('.yl-room')[1]!.inert).toBe(true)
    await act(async () => vi.advanceTimersByTime(220))
    expect(rows().map((row) => row.text)).toEqual(['a', 'c'])
  })
})
