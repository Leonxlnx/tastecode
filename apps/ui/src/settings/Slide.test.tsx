// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Slide } from './Slide'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
/** What moved: the element's words, and where from and to. */
let moved: { what: string; from: string; to: string; end: () => void }[] = []

beforeEach(() => {
  moved = []
  // happy-dom lays nothing out and has no animations of its own.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    let end = () => {}
    const finished = new Promise<void>((resolve) => (end = resolve))
    const [from, to] = frames as { translate: string }[]
    moved.push({ what: this.textContent ?? '', from: from!.translate, to: to!.translate, end })
    return { finished, cancel: () => {} } as unknown as Animation
  } as typeof HTMLElement.prototype.animate
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
  vi.restoreAllMocks()
  delete (HTMLElement.prototype as { animate?: unknown }).animate
})

const show = (group: string, at: number, words: string) =>
  act(() =>
    root.render(
      <Slide group={group} at={at}>
        <div>{words}</div>
      </Slide>,
    ),
  )

describe('a page beside another', () => {
  it('pushes the old one out to one side, and back to the other', async () => {
    show('general', 0, 'General')
    show('general', 1, 'Import')
    expect(moved.map(({ what, from, to }) => [what, from, to])).toEqual([
      ['General', '0px', '-100%'],
      ['Import', '100%', '0'],
    ])
    expect(page.querySelectorAll('.f-set__was')).toHaveLength(1)
    await act(async () => moved[1]!.end())
    expect(page.querySelector('.f-set__was')).toBeNull()
    expect(page.querySelector('[data-sliding]')).toBeNull()

    moved = []
    show('general', 0, 'General')
    expect(moved.map(({ what, to }) => [what, to])).toEqual([
      ['Import', '100%'],
      ['General', '0'],
    ])
  })

  it('leaves a page of another group simply there', () => {
    show('general', 1, 'Import')
    show('usage', 0, 'Usage')
    expect(moved).toEqual([])
    expect(page.textContent).toBe('Usage')
  })
})
