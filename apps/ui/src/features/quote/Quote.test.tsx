// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const added = vi.hoisted(() => [] as string[])
vi.mock('../../chat/refill', () => ({
  addWords: (_field: HTMLElement, text: string) => added.push(text),
}))
const { Quote } = await import('./Quote')
const { quoteOf } = await import('./words')

afterEach(() => {
  cleanup()
  added.length = 0
  document.getSelection()?.removeAllRanges()
})

const show = (field = true) =>
  render(
    <div className="yl-thread">
      <div className="yl-thread__scroll">
        <p id="mine">my own words</p>
        <div className="yl-md">
          <p id="one">The total is wrong here.</p>
        </div>
        <div className="yl-md">
          <p id="two">Another reply.</p>
        </div>
      </div>
      {field && <div className="yl-chat__field" />}
      <Quote />
    </div>,
  )

const select = async (from: string, to = from) => {
  const range = document.createRange()
  range.setStart(document.getElementById(from)!.firstChild!, 0)
  const end = document.getElementById(to)!.firstChild!
  range.setEnd(end, end.textContent!.length)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(range)
  await act(async () => {
    fireEvent.pointerUp(document.body)
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
}
const button = () => screen.queryByText('Quote')

describe('Quote', () => {
  it('puts the selected words of a reply in the chat box as a quote', async () => {
    show()
    expect(button()).toBeNull()
    await select('one')
    fireEvent.click(button()!)
    expect(added).toEqual(['> The total is wrong here.\n\n'])
    expect(button()).toBeNull()
  })

  it('is not there for your own words, over two replies, or without a chat box', async () => {
    show()
    await select('mine')
    expect(button()).toBeNull()
    await select('one', 'two')
    expect(button()).toBeNull()
    cleanup()
    show(false)
    await select('one')
    expect(button()).toBeNull()
  })

  it('goes away as the transcript scrolls', async () => {
    show()
    await select('one')
    expect(button()).not.toBeNull()
    fireEvent.scroll(document.querySelector('.yl-thread__scroll')!)
    expect(button()).toBeNull()
  })
})

it('quotes every line, without the empty ones around them', () => {
  expect(quoteOf('\n\nFirst \r\n\n\n\nsecond\u00a0line\n')).toBe('> First\n>\n> second line')
})
