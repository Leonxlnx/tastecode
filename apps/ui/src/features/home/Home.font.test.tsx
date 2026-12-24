// @vitest-environment happy-dom
/** Titles are measured before they are drawn, in the font they are drawn in: also when that comes late. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatSummary } from '@yolren/contracts'

const TITLE = 'Offline drafts in the editor'

vi.mock('./data', async (original) => {
  const data = await original<typeof import('./data')>()
  const chat = { id: 'a', title: TITLE, cwd: '', agent: 'codex', state: 'idle', unread: false }
  const summary = { ...chat, created: 0, updated: 0 } as ChatSummary
  const held = { known: true, entries: data.entriesOf([data.homeChat(summary, new Map())], 0) }
  return { ...data, useHomeEntries: () => held }
})
vi.mock('../../host', () => ({
  host: { engine: true, demo: false, on: () => () => {}, send: () => {} },
}))
vi.mock('../backdrop/home', () => ({ HomeBackdrop: () => null }))

import { Home } from './Home'
import { measureTitle, widthOf } from './words'

/** How wide the font that is there draws a letter, of its size. */
let letter = 0.3
/** Draws as a browser does: "ffl" is one sign while the letters have no space between them. */
const ink = {
  font: '',
  letterSpacing: '0px',
  measureText(text: string) {
    const size = Number(/([\d.]+)px/.exec(this.font)![1])
    const space = parseFloat(this.letterSpacing)
    const signs = [...new Intl.Segmenter().segment(space ? text : text.replaceAll('ffl', 'f'))]
      .length
    return { width: signs * (letter * size + space), actualBoundingBoxLeft: 0 }
  },
}
// Only for measuring: what the page draws and reads has no canvas here, as in every test.
HTMLCanvasElement.prototype.getContext = function (
  this: HTMLCanvasElement,
  _kind: string,
  options?: object,
) {
  return this.isConnected || options ? null : ink
} as unknown as typeof HTMLCanvasElement.prototype.getContext

afterEach(() => {
  Reflect.deleteProperty(document, 'fonts')
  letter = 0.3
})

it('measures the letters as they are drawn: apart, and an emoji of several signs as one', () => {
  expect(measureTitle('Offline', 'a')).toMatchObject({ letters: 7, width: expect.closeTo(2.1, 5) })
  expect(measureTitle('Go \u{1F469}\u200D\u{1F4BB}', 'a')).toMatchObject({
    letters: 4,
    width: expect.closeTo(1.2, 5),
  })
  expect(widthOf('Offline', { family: 'a', size: 10 })).toBeCloseTo(7 * (3 - 0.08), 5)
  expect(ink.letterSpacing).toBe('0px')
})

it('measures the titles again when their font comes after they were drawn', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const fonts = Object.assign(new EventTarget(), { load: () => new Promise(() => {}) })
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  for (const [name, value] of Object.entries({
    clientWidth: 1032,
    clientHeight: 748,
    offsetHeight: 40,
  }))
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value })
  Element.prototype.animate = () =>
    ({ finished: Promise.resolve(), playState: 'finished' }) as unknown as Animation

  const page = document.createElement('div')
  page.style.setProperty('--home-title', '"Geist Variable", sans-serif')
  document.body.append(page)
  const root = createRoot(page)
  await act(async () =>
    root.render(
      <div className="nd-body">
        <form className="yl-chat">
          <div className="yl-chat__field" />
        </form>
        <Home on hasTab={() => false} onOpen={() => {}} />
      </div>,
    ),
  )
  const title = () => page.querySelector('[data-chat="a"] .f-home__title')?.textContent
  // The font does not come: after a moment the titles are drawn without it.
  for (let i = 0; i < 100 && !title(); i += 1)
    await act(async () => new Promise((done) => setTimeout(done, 20)))
  expect(title()).toBe(TITLE)

  const comes = (family: string) =>
    act(async () => {
      fonts.dispatchEvent(Object.assign(new Event('loadingdone'), { fontfaces: [{ family }] }))
    })
  letter = 1.2
  await comes('Geist Mono')
  expect(title()).toBe(TITLE)
  await comes('Geist Variable')
  expect(title()).toMatch(/^Offline.*…$/)
  letter = 0.3
  await comes('"Geist Variable"')
  expect(title()).toBe(TITLE)

  await act(async () => root.unmount())
  page.remove()
})
