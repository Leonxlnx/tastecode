// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { stillCopy } from './flip'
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
