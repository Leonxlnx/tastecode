// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { Appearance } = await import('./Appearance')
const { DEFAULT_FACE, setFace } = await import('../features/home/face')
const { readSize, setReadSize } = await import('../features/reading/size')
const { codeFont, setCodeFont } = await import('../features/reading/codeFont')
const { setTint, tintNow } = await import('../features/agentset/tint')
const { setThemeChoice } = await import('../theme')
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
  it('has the colors, the picture behind the app, the text and the headline', () => {
    expect([...page.querySelectorAll('.yl-set__heading h2')].map((one) => one.textContent)).toEqual(
      expect.arrayContaining(['Colors', 'Background', 'Text', 'New chat']),
    )
    expect(labels()).toEqual(
      expect.arrayContaining([
        'Color',
        'Picture behind the app',
        'Text size in chats',
        'Code font',
        'Headline',
      ]),
    )
    // How it lies is asked once there is one, and a browser has no window to make glass.
    expect(labels()).not.toContain('Dim')
    expect(labels()).not.toContain('Glass')
  })

  it('shows light and dark as pictures to press, which a key goes through too', () => {
    const group = page.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Light or dark"]',
    )!
    const looks = [...group.querySelectorAll<HTMLElement>('[role="radio"]')]
    const chosen = () => looks.findIndex((one) => one.getAttribute('aria-checked') === 'true')
    expect(looks.map((one) => one.textContent)).toEqual(['System', 'Light', 'Dark'])
    act(() => looks[2]!.click())
    expect(document.documentElement.dataset['theme']).toBe('dark')
    expect(chosen()).toBe(2)
    act(() => looks[1]!.click())
    expect(document.documentElement.dataset['theme']).toBe('light')
    act(() => {
      group.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(chosen()).toBe(0)
    // One stop for the Tab key, on the one that is chosen.
    expect(looks.map((one) => one.tabIndex)).toEqual([0, -1, -1])
  })

  it('brings up the page a choice is seen on', () => {
    const shown = () => page.querySelector('.f-scene__pic[role="img"]')!.getAttribute('aria-label')
    expect(shown()).toMatch(/^A chat/)
    act(() => setFace({ face: 'dots' }))
    expect(shown()).toMatch(/^New chat/)
    act(() => setReadSize('large'))
    expect(shown()).toMatch(/^A chat/)
    act(() => {
      setReadSize('medium')
      setFace({ face: 'clock' })
    })
  })

  it('puts everything back with Reset, and all of it back again with Undo', async () => {
    const button = (says: string) =>
      [...page.querySelectorAll('button')].find((one) => one.textContent === says)
    act(() => {
      setThemeChoice('system')
      setFace(DEFAULT_FACE)
    })
    // Nothing to put back.
    expect(button('Reset')).toBeUndefined()
    act(() => {
      setTint('rose')
      setReadSize('large')
      setCodeFont('Cascadia Mono')
    })
    await act(async () => button('Reset')!.click())
    expect([tintNow(), readSize(), codeFont()]).toEqual(['violet', 'medium', ''])
    await act(async () => button('Undo')!.click())
    expect([tintNow(), readSize(), codeFont()]).toEqual(['rose', 'large', 'Cascadia Mono'])
    await act(async () => button('Reset')!.click())
    // A choice since then stands: there is no way back past it.
    act(() => setReadSize('small'))
    expect(button('Undo')).toBeUndefined()
    act(() => setReadSize('medium'))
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
