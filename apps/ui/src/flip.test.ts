// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { beforeKey, play, snapshot, stillCopy } from './flip'
import { styleFiles } from './features/themes/css-tokens.test-support'

it('makes a still picture: nothing in it comes in a second time, or can be used or found', () => {
  const row = document.createElement('div')
  row.id = 'row'
  row.dataset['flip'] = 'chat:1'
  row.innerHTML = '<p id="words" class="yl-arrive">Allow this?</p><svg><mask id="cut"></mask></svg>'
  const copy = stillCopy(row)
  expect(copy.textContent).toBe('Allow this?')
  expect(copy.inert).toBe(true)
  expect(copy.getAttribute('aria-hidden')).toBe('true')
  expect(copy.querySelector('[data-flip]')).toBeNull()
  // Only an icon's mask keeps its id: the icon finds it by that.
  expect([...copy.querySelectorAll('[id]')].map((one) => one.id)).toEqual(['cut'])
  expect(copy.hasAttribute('id') || copy.hasAttribute('data-flip')).toBe(false)
  expect(copy.classList.contains('yl-still')).toBe(true)
  expect(styleFiles().find((sheet) => sheet.name === 'desktop.css')!.css).toMatch(
    /\.yl-still \* \{\s*animation: none !important;\s*transition: none !important;/,
  )
})

it('leaves a row alone that stood there before a list came in anew', () => {
  const list = document.createElement('div')
  const at = (name: string, top: number) => {
    const row = document.createElement('div')
    row.dataset['flip'] = name
    row.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList
    row.getBoundingClientRect = () => new DOMRect(0, top, 10, 10)
    return row
  }
  list.append(at('stays', 0), at('moved', 30), at('new', 40))
  list.getAnimations = () => []
  document.body.append(list)
  const had = HTMLElement.prototype.animate
  const moves: [string, number | undefined][] = []
  HTMLElement.prototype.animate = function (this: HTMLElement, _frames, options) {
    const delay = (options as KeyframeAnimationOptions).delay as number | undefined
    moves.push([this.dataset['flip'] ?? 'picture', delay])
    return { finished: new Promise(() => {}) } as unknown as Animation
  }
  play(
    list,
    new Map(
      [at('stays', 0), at('moved', 10)].map((row) => [
        beforeKey(row.dataset['flip']!),
        { box: row.getBoundingClientRect(), item: row },
      ]),
    ),
  )
  HTMLElement.prototype.animate = had
  expect(moves).toEqual([
    ['moved', 0],
    ['new', 70],
    ['picture', undefined],
  ])
  list.remove()
})

it('takes a still picture of the row that left, and of no row that stays', () => {
  const list = document.createElement('div')
  const rows = ['one', 'two', 'three'].map((name) => {
    const row = document.createElement('div')
    row.dataset['flip'] = name
    row.textContent = name
    row.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList
    return row
  })
  list.append(...rows)
  list.getAnimations = () => []
  document.body.append(list)
  const copies = rows.map((row) => vi.spyOn(row, 'cloneNode'))
  const had = HTMLElement.prototype.animate
  const animate = vi.fn(() => ({ finished: new Promise(() => {}) }) as unknown as Animation)
  HTMLElement.prototype.animate = animate
  const from = snapshot(list)
  rows[1]!.remove()
  play(list, from)
  HTMLElement.prototype.animate = had
  expect(copies.map((copy) => copy.mock.calls.length)).toEqual([0, 1, 0])
  expect([...list.querySelectorAll('.yl-still')].map((copy) => copy.textContent)).toEqual(['two'])
  expect(animate).toHaveBeenCalledOnce()
  list.remove()
})

it('moves nothing that nobody can see: rows above and below the window', () => {
  const list = document.createElement('div')
  const under = window.innerHeight + 200
  const at = (name: string, top: number) => {
    const row = document.createElement('div')
    row.dataset['flip'] = name
    row.textContent = name
    row.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList
    row.getBoundingClientRect = () => new DOMRect(0, top, 10, 10)
    return row
  }
  const was = [
    at('left', 20),
    at('left below', under),
    at('left above', -200),
    at('comes up', under),
    at('stays below', under + 60),
  ]
  list.append(...was)
  list.getAnimations = () => []
  document.body.append(list)
  const from = snapshot(list)
  list.replaceChildren(
    at('comes up', 30),
    at('stays below', under),
    at('new', 40),
    at('new below', under),
  )
  const had = HTMLElement.prototype.animate
  const moves: string[] = []
  HTMLElement.prototype.animate = function (this: HTMLElement) {
    moves.push(this.textContent)
    return { finished: new Promise(() => {}) } as unknown as Animation
  }
  play(list, from)
  HTMLElement.prototype.animate = had
  expect(moves).toEqual(['comes up', 'new', 'left'])
  expect([...list.querySelectorAll('.yl-still')].map((copy) => copy.textContent)).toEqual(['left'])
  list.remove()
})
