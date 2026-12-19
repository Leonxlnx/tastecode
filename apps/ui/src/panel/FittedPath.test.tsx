// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../Tip', () => ({ Tip: () => null }))

const { FittedPath } = await import('./parts')

/** A header this many letters wide: a letter is 7 px, the fade's room 16 px. */
let letters = 0
const LETTER = 7

let page: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return letters * LETTER + 16
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return (this.textContent ?? '').length * LETTER + 16
    },
  })
})

beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const shown = async (path: string, width: number) => {
  letters = width
  await act(async () => root.render(<FittedPath path={path} />))
  const span = page.querySelector('span')!
  return { text: span.textContent, title: span.title }
}

describe('a folder path in a header', () => {
  const PATH = 'E:\\tcw\\lu-data\\gate-a\\tpl\\web-app'

  it('is whole where it fits', async () => {
    expect(await shown(PATH, 60)).toEqual({ text: PATH, title: PATH })
  })

  it('drops whole folders from the front, never cutting inside a name', async () => {
    expect((await shown(PATH, 26)).text).toBe('E:\\…\\gate-a\\tpl\\web-app')
    expect((await shown(PATH, 16)).text).toBe('E:\\…\\tpl\\web-app')
    expect((await shown(PATH, 12)).text).toBe('E:\\…\\web-app')
  })

  it('keeps the folder’s name alone when nothing else fits', async () => {
    expect(await shown(PATH, 8)).toEqual({ text: 'web-app', title: PATH })
    expect((await shown('~/site/web-app', 11)).text).toBe('~/…/web-app')
  })

  it('starts whole again for another path', async () => {
    await shown(PATH, 12)
    expect((await shown('~\\a\\b', 12)).text).toBe('~\\a\\b')
  })
})
