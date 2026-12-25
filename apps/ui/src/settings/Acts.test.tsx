// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { Acts } from './Acts'

afterEach(cleanup)

function Row() {
  const [asking, setAsking] = useState(false)
  return asking ? (
    <Acts at="asks">
      <button onClick={() => setAsking(false)}>Cancel</button>
      <button>Remove for good</button>
    </Acts>
  ) : (
    <Acts at="acts">
      <button>Edit</button>
      <button onClick={() => setAsking(true)}>Remove</button>
    </Acts>
  )
}

it('keeps the focus in the row: on the harmless answer, then back on what asked', () => {
  render(<Row />)
  const remove = screen.getByText('Remove')
  remove.focus()
  fireEvent.click(remove)
  expect(document.activeElement).toBe(screen.getByText('Cancel'))
  fireEvent.click(screen.getByText('Cancel'))
  expect(document.activeElement).toBe(screen.getByText('Remove'))
})

it('leaves the focus where the user has it', () => {
  render(
    <>
      <input aria-label="Elsewhere" />
      <Row />
    </>,
  )
  screen.getByLabelText('Elsewhere').focus()
  fireEvent.click(screen.getByText('Remove'))
  expect(document.activeElement).toBe(screen.getByLabelText('Elsewhere'))
})
