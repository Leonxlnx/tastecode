// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { whenCut } from './cut'
import { Pick } from './parts'

afterEach(cleanup)

/** Nothing is laid out here: how wide the words are, and the room they have. */
const lay = (at: Element, words: number, room: number) => {
  Object.defineProperty(at, 'scrollWidth', { configurable: true, value: words })
  Object.defineProperty(at, 'clientWidth', { configurable: true, value: room })
}

it('says a name in a hint only while it is cut off', () => {
  render(<span {...whenCut('A very long name')}>A very long name</span>)
  const name = screen.getByText('A very long name')
  lay(name, 90, 90)
  fireEvent.pointerEnter(name)
  expect(name.hasAttribute('title')).toBe(false)
  lay(name, 120, 90)
  fireEvent.pointerEnter(name)
  expect(name.title).toBe('A very long name')
  lay(name, 90, 90)
  fireEvent.pointerEnter(name)
  expect(name.hasAttribute('title')).toBe(false)
})

it('gives a choice no hint that only repeats it', () => {
  render(
    <Pick label="Project" value="hi" options={[{ id: 'hi', label: 'hi' }]} onChange={() => {}} />,
  )
  const button = screen.getByRole('button', { name: 'Project: hi' })
  fireEvent.pointerEnter(button)
  expect(button.hasAttribute('title')).toBe(false)
  // The button gives way to its words, which are the ones that are cut.
  lay(button.querySelector('span')!, 300, 120)
  fireEvent.pointerEnter(button)
  expect(button.title).toBe('hi')
})
