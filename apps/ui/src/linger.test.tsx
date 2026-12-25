// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useLinger } from './linger'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let calm = false

function List({ names }: { names: string[] }) {
  return useLinger(names, (name) => name, 100).map(({ key, item, gone }) => (
    <i key={key} data-gone={gone || undefined}>
      {item}
    </i>
  ))
}

const show = (...names: string[]) => act(async () => root.render(<List names={names} />))
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms))
const drawn = () =>
  [...host.querySelectorAll('i')].map(
    (one) => (one.dataset['gone'] === undefined ? '' : '-') + one.textContent,
  )

beforeEach(() => {
  vi.useFakeTimers()
  calm = false
  vi.stubGlobal('matchMedia', () => ({ matches: calm }))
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

it('keeps what left at its place until its way out is over', async () => {
  await show('a', 'b', 'c')
  await show('a', 'c')
  expect(drawn()).toEqual(['a', '-b', 'c'])
  await pass(99)
  expect(drawn()).toEqual(['a', '-b', 'c'])
  await pass(1)
  expect(drawn()).toEqual(['a', 'c'])
})

it('gives back the same element when it returns while leaving, and keeps it', async () => {
  await show('a')
  const element = host.querySelector('i')
  await show()
  expect(drawn()).toEqual(['-a'])
  await pass(60)
  await show('a')
  expect(drawn()).toEqual(['a'])
  expect(host.querySelector('i')).toBe(element)
  await pass(500)
  expect(drawn()).toEqual(['a'])
})

it('times each on its own, however quickly others follow', async () => {
  await show('a')
  await show('b')
  await pass(60)
  await show('c')
  expect(drawn().toSorted()).toEqual(['-a', '-b', 'c'])
  await pass(40)
  expect(drawn().toSorted()).toEqual(['-b', 'c'])
  await pass(60)
  expect(drawn()).toEqual(['c'])
})

it('counts a second leaving from its own start', async () => {
  await show('a')
  await show()
  await pass(80)
  await show('a')
  await show()
  await pass(80)
  expect(drawn()).toEqual(['-a'])
  await pass(20)
  expect(drawn()).toEqual([])
})

it('shows what left as it last was, not as it came', async () => {
  function Named({ people }: { people: { id: string; name: string }[] }) {
    return useLinger(people, (one) => one.id, 100).map(({ key, item }) => (
      <i key={key}>{item.name}</i>
    ))
  }
  await act(async () => root.render(<Named people={[{ id: '1', name: 'first' }]} />))
  await act(async () => root.render(<Named people={[{ id: '1', name: 'later' }]} />))
  await act(async () => root.render(<Named people={[]} />))
  expect(drawn()).toEqual(['later'])
})

it('lets go at once with reduced motion', async () => {
  calm = true
  await show('a', 'b')
  await show('b')
  expect(drawn()).toEqual(['b'])
})

it('lets go at once in a window nobody sees', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await show('a', 'b')
  await show('b')
  expect(drawn()).toEqual(['b'])
  hidden.mockRestore()
})
