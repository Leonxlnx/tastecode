// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOLD_MS, useLast } from './last'

let page: HTMLDivElement
let root: Root
let drawn = 0

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  vi.useFakeTimers()
  drawn = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
  vi.useRealTimers()
})

function Card({ words }: { words: string }) {
  drawn++
  // A new list with every drawing, as the waiting messages are.
  const shown = useLast(words ? words.split(' ') : [])
  return <p>{shown.join('+')}</p>
}

const draw = (words: string) => act(() => root.render(<Card words={words} />))

describe('what was there last', () => {
  it('stays while its box folds, then goes', () => {
    draw('one two')
    expect(page.textContent).toBe('one+two')
    draw('')
    expect(page.textContent).toBe('one+two')
    act(() => vi.advanceTimersByTime(FOLD_MS - 20))
    expect(page.textContent).toBe('one+two')
    act(() => vi.advanceTimersByTime(40))
    expect(page.textContent).toBe('')
  })

  it('goes in time while an answer streams and draws the chat again and again', () => {
    draw('one')
    draw('')
    for (let at = 0; at < FOLD_MS + 40; at += 20) {
      act(() => vi.advanceTimersByTime(20))
      draw('')
    }
    expect(page.textContent).toBe('')
  })

  it('gives way at once to what comes meanwhile', () => {
    draw('one')
    draw('')
    draw('three')
    expect(page.textContent).toBe('three')
    act(() => vi.advanceTimersByTime(FOLD_MS * 2))
    expect(page.textContent).toBe('three')
  })

  it('draws no more often for a list made anew each time', () => {
    draw('one two')
    const before = drawn
    draw('one two')
    expect(drawn).toBe(before + 1)
  })
})
