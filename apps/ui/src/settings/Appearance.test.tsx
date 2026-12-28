// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { Appearance } = await import('./Appearance')
const { setFace } = await import('../features/home/face')
const { onHomeEditAsk, takeHomeEdit } = await import('../features/home/askEdit')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
beforeEach(() => {
  page = document.createElement('div')
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Appearance />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const labels = () => [...page.querySelectorAll('.yl-set__label')].map((one) => one.textContent)

describe('Settings › Appearance', () => {
  it('has the colors, the text and the headline, and nothing about a background', () => {
    expect([...page.querySelectorAll('.yl-set__heading h2')].map((one) => one.textContent)).toEqual(
      expect.arrayContaining(['Colors', 'Text', 'New chat']),
    )
    expect(labels()).toEqual(
      expect.arrayContaining(['Light or dark', 'Color', 'Text size in chats', 'Headline']),
    )
    expect(page.textContent).not.toMatch(/background/i)
  })

  it('asks New chat for the headline’s editor, which takes the ask once', () => {
    const heard = vi.fn()
    const stop = onHomeEditAsk(heard)
    const edit = [...page.querySelectorAll('button')].find((one) =>
      one.textContent?.includes('Edit the headline'),
    )!
    act(() => edit.click())
    expect(heard).toHaveBeenCalledOnce()
    expect([takeHomeEdit(), takeHomeEdit()]).toEqual([true, false])
    stop()
  })

  it('has nothing to edit while there is no headline', () => {
    act(() => setFace({ face: 'none' }))
    expect(labels()).not.toContain('Edit the headline')
    act(() => setFace({ face: 'clock' }))
    expect(labels()).toContain('Edit the headline')
  })
})
