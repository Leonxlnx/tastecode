// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Flipping } from './Flipping'

const flip = vi.hoisted(() => ({
  seen: [] as string[][],
  play: vi.fn(),
}))
const keysIn = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLElement>('[data-flip]')].map((row) => row.dataset['flip']!)
vi.mock('./flip', () => ({
  snapshot: (box: HTMLElement) => {
    flip.seen.push(keysIn(box))
    return new Map()
  },
  play: flip.play,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let reduced = false
const settled = vi.fn()

const list = (keys: string[], title = '') =>
  act(async () =>
    root.render(
      <Flipping of={keys.join(' ')} className="rows" title={title} onSettle={settled}>
        {keys.map((key) => (
          <p key={key} data-flip={key} />
        ))}
      </Flipping>,
    ),
  )

beforeEach(() => {
  reduced = false
  flip.seen = []
  flip.play.mockClear()
  settled.mockReset()
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('reads where the rows were before they change, and moves them once they have', async () => {
  await list(['a', 'b'])
  flip.play.mockImplementationOnce((box: HTMLElement) => expect(keysIn(box)).toEqual(['b']))
  await list(['b'])
  expect(flip.seen).toEqual([['a', 'b']])
  expect(flip.play).toHaveBeenCalledTimes(1)
  expect(host.querySelector('.rows')!.classList.contains('yl-flipping')).toBe(true)
})

it('lets the list be scrolled before anything glides, and with reduced motion too', async () => {
  settled.mockImplementation(() => expect(flip.play).not.toHaveBeenCalled())
  await list(['a', 'b'])
  expect(settled).not.toHaveBeenCalled()
  await list(['b'])
  expect(settled).toHaveBeenCalledTimes(1)
  expect(flip.play).toHaveBeenCalledTimes(1)
  settled.mockReset()
  reduced = true
  await list(['b', 'c'])
  expect(settled).toHaveBeenCalledTimes(1)
})

it('does nothing while the same rows are listed', async () => {
  await list(['a', 'b'])
  await list(['a', 'b'], 'said anew')
  expect(host.querySelector<HTMLElement>('.rows')!.title).toBe('said anew')
  expect(flip.seen).toEqual([])
})

it('reads and moves nothing with reduced motion', async () => {
  reduced = true
  await list(['a', 'b'])
  await list(['b'])
  expect(flip.seen).toEqual([])
  expect(flip.play).not.toHaveBeenCalled()
})
