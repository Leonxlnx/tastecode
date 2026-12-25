// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { play, snapshot, stillCopy } from './flip'
import { styleFiles } from './features/themes/css-tokens.test-support'

it('makes a still picture: nothing in it comes in a second time, or can be used or found', () => {
  const row = document.createElement('div')
  row.id = 'row'
  row.dataset['flip'] = 'chat:1'
  row.innerHTML = '<p id="words" class="yl-arrive">Allow this?</p>'
  const copy = stillCopy(row)
  expect(copy.textContent).toBe('Allow this?')
  expect(copy.inert).toBe(true)
  expect(copy.getAttribute('aria-hidden')).toBe('true')
  expect(copy.querySelector('[id], [data-flip]')).toBeNull()
  expect(copy.hasAttribute('id') || copy.hasAttribute('data-flip')).toBe(false)
  expect(copy.classList.contains('yl-still')).toBe(true)
  expect(styleFiles().find((sheet) => sheet.name === 'desktop.css')!.css).toMatch(
    /\.yl-still \* \{\s*animation: none !important;/,
  )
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
