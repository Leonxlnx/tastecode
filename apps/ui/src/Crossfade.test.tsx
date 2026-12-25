// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Crossfade } from './Crossfade'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
const had = { animate: proto['animate'], getClientRects: proto['getClientRects'] }
let ends: (() => void)[] = []
let page: HTMLElement
let root: Root
beforeEach(() => {
  ends = []
  proto['getClientRects'] = () => [new DOMRect(0, 0, 1, 1)]
  proto['animate'] = () => ({ finished: new Promise<void>((end) => ends.push(end)) })
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
  Object.assign(proto, had)
})

const settled = vi.fn()
const show = (of: string) =>
  act(async () =>
    root.render(
      <Crossfade of={of} onSettle={settled}>
        <div key={of} id={of}>
          <button>{of}</button>
        </div>
      </Crossfade>,
    ),
  )
const was = () => [...page.querySelectorAll<HTMLElement>('.yl-crossfade__was')]

it('fades a still picture of the old one, which can not be reached, over the new one', async () => {
  await show('general')
  expect(was()).toEqual([])
  await show('agents')
  expect(settled).toHaveBeenCalledOnce()
  expect(page.querySelector('#general')).toBeNull()
  expect(page.querySelector('#agents')).not.toBeNull()
  expect(was().map((one) => one.textContent)).toEqual(['general'])
  expect(was()[0]!.inert).toBe(true)

  // Quick repeats: never two pictures at once.
  await show('models')
  expect(was().map((one) => one.textContent)).toEqual(['agents'])
  await act(async () => ends.forEach((end) => end()))
  expect(was()).toEqual([])
})

it('shows the old one as it stood: its lists scrolled, and no brighter than it was', async () => {
  const frames: Keyframe[][] = []
  proto['animate'] = (one: Keyframe[]) => {
    frames.push(one)
    return { finished: new Promise(() => {}) }
  }
  await show('import')
  page.querySelector('button')!.scrollTop = 420
  page.querySelector<HTMLElement>('#import')!.style.opacity = '0.4'
  await show('agents')
  expect(was()[0]!.querySelector('button')!.scrollTop).toBe(420)
  expect(frames).toEqual([[{ opacity: '0.4' }, { opacity: 0 }]])
})

it('leaves the same one alone', async () => {
  await show('general')
  await show('general')
  expect(was()).toEqual([])
})
