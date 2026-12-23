// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { caretAt, endOf, lineBefore } from './message'

afterEach(() => document.body.replaceChildren())

/** The line before a caret at the end of `last` in a box that holds `html`. */
function lineIn(html: string, last: (box: HTMLElement) => HTMLElement) {
  const box = document.createElement('div')
  box.innerHTML = html
  document.body.append(box)
  caretAt(endOf(last(box)))
  return lineBefore(box)
}

describe('the line before the caret', () => {
  // Chromium writes a new line into the box as a block of its own.
  it('starts anew in a block, as the message sent does', () => {
    expect(lineIn('• one<div>• </div>', (box) => box.querySelector('div')!)).toBe('• ')
    expect(lineIn('first line<div>/mo</div>', (box) => box.querySelector('div')!)).toBe('/mo')
  })

  it('starts anew after a break, and runs on past a chip', () => {
    expect(lineIn('one<br>two', (box) => box)).toBe('two')
    expect(lineIn('see <span class="yl-inline">a.ts</span> and', (box) => box)).toBe('see ￼ and')
  })
})
