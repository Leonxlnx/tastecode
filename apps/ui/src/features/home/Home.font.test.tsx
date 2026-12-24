// @vitest-environment happy-dom
/** Titles are measured before they are drawn, in the font they are drawn in: also when that comes late. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

const { chats, places } = vi.hoisted(() => ({
  chats: [
    {
      id: 'a',
      title: 'Offline drafts in the editor',
      cwd: '/work/web',
      agent: 'codex',
      created: 0,
      updated: 0,
      state: 'idle',
      unread: false,
    },
  ],
  places: [{ path: '/work/web', name: 'website' }],
}))

vi.mock('../../chat/store', () => ({
  useChats: () => chats,
  useChatsKnown: () => true,
  renameChat: () => {},
  answerWaiting: () => {},
}))
vi.mock('../sidebar/store', () => {
  const wishes = new Map()
  return {
    usePlaces: () => places,
    useWishes: () => wishes,
    placed: (all: unknown) => all,
    shelved: (chat: unknown) => chat,
  }
})
vi.mock('../../workspace', () => ({
  useWorkspace: () => ({ project: '' }),
  openFolder: async () => {},
}))
vi.mock('../../projectDialog', () => ({ openNewProject: () => {} }))
vi.mock('../../settingsAsk', () => ({ askSettings: () => {} }))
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
  const plain = measureTitle('Offline', 'a')
  expect(plain.letters).toBeCloseTo(7, 5)
  expect(plain.width).toBeCloseTo(2.1, 5)
  const emoji = measureTitle('Go \u{1F469}\u200D\u{1F4BB}', 'a')
  expect(emoji.letters).toBeCloseTo(4, 5)
  expect(emoji.width).toBeCloseTo(1.2, 5)
  expect(widthOf('Offline', { family: 'a', size: 10 })).toBeCloseTo(7 * (3 - 0.08), 5)
  expect(ink.letterSpacing).toBe('0px')
})

it('measures the titles again when their font comes after they were drawn', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const fonts = Object.assign(new EventTarget(), { load: () => new Promise(() => {}) })
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  const get = (name: string, read: (el: HTMLElement) => number) =>
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return read(this)
      },
    })
  get('clientWidth', () => 1672)
  get('clientHeight', () => 1082)
  get('offsetHeight', (el) =>
    el.matches('.yl-chat__field') ? 66 : el.matches('.yl-chat') ? 153 : 0,
  )
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList
  HTMLElement.prototype.showPopover ??= () => {}
  Element.prototype.animate = () =>
    ({ finished: Promise.resolve(), playState: 'finished' }) as unknown as Animation

  const page = document.createElement('div')
  document.body.append(page)
  const root = createRoot(page)
  await act(async () =>
    root.render(
      <div className="nd">
        <div className="nd-body" data-on="">
          <form className="yl-chat">
            <div className="yl-chat__field" tabIndex={0} />
            <div className="yl-chat__row" />
          </form>
          <Home on hasTab={() => false} onOpen={() => {}} />
        </div>
      </div>,
    ),
  )
  // The stylesheet names the font; there is none here.
  page
    .querySelector<HTMLElement>('.f-home')!
    .style.setProperty('--home-title', '"Geist Variable", sans-serif')
  await act(async () => void window.dispatchEvent(new Event('resize')))
  const title = () => page.querySelector('[data-chat="a"] .f-home__title')?.textContent
  // The font does not come: after a moment the titles are drawn without it.
  for (let i = 0; i < 200 && !title(); i += 1)
    await act(async () => new Promise((done) => setTimeout(done, 20)))
  expect(title()).toBe('Offline drafts in the editor')

  const comes = (family: string) =>
    act(async () => {
      fonts.dispatchEvent(Object.assign(new Event('loadingdone'), { fontfaces: [{ family }] }))
    })
  letter = 1.1
  await comes('Geist Mono')
  expect(title()).toBe('Offline drafts in the editor')
  await comes('Geist Variable')
  expect(title()).toMatch(/^Offline.*…$/)
  letter = 0.3
  await comes('"Geist Variable"')
  expect(title()).toBe('Offline drafts in the editor')

  await act(async () => root.unmount())
  page.remove()
})
