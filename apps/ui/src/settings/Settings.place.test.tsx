// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../system', () => ({ WINDOWS: true }))
vi.mock('../features/sidebar/ArchiveSetting', () => ({ ArchiveSetting: () => null }))

const { Settings } = await import('../Settings')
const { forgetSettingsScroll } = await import('./place')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.animate ??= () => ({ finished: Promise.resolve() }) as unknown as Animation
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

// The pop-up's own scroll box, a fresh one each time it is drawn. Its scroll place is a plain
// number here, and `room` how far there is to scroll.
let root: Root
let host: HTMLElement
let room = Infinity
const tops = new WeakMap<Element, number>()
Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
  configurable: true,
  get(this: HTMLElement) {
    return tops.get(this) ?? 0
  },
  set(this: HTMLElement, value: number) {
    tops.set(this, Math.min(value, room))
    this.dispatchEvent(new Event('scroll'))
  },
})
HTMLElement.prototype.scrollTo = function (this: HTMLElement, to?: ScrollToOptions | number) {
  this.scrollTop = typeof to === 'object' ? (to.top ?? 0) : 0
} as typeof HTMLElement.prototype.scrollTo
const body = () => host.querySelector<HTMLElement>('.f-set__body')!
const draw = (props: { section?: 'general' | 'shortcuts' | 'about'; run?: number } = {}) => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const picked: string[] = []
  act(() =>
    root.render(
      <Settings
        section={props.section ?? 'shortcuts'}
        run={props.run ?? 0}
        onClose={() => {}}
        onSection={(one) => picked.push(one)}
      />,
    ),
  )
  return picked
}
const away = () => {
  act(() => root.unmount())
  host.remove()
}
const settle = () => act(async () => new Promise((done) => setTimeout(done, 40)))

beforeEach(() => {
  room = Infinity
  forgetSettingsScroll()
})
afterEach(() => {
  if (host.isConnected) away()
})

describe('Settings comes back where it was scrolled', () => {
  it('drawn afresh on the same section, it is put back', async () => {
    draw()
    body().scrollTop = 420
    away()
    draw()
    await settle()
    expect(body().scrollTop).toBe(420)
  })

  it('starts at the top for a place that names a section (a new ask)', async () => {
    draw()
    body().scrollTop = 420
    away()
    draw({ run: 1 })
    await settle()
    expect(body().scrollTop).toBe(0)
  })

  it('starts another section at its top, and says which one was picked', async () => {
    const picked = draw()
    body().scrollTop = 420
    act(() => host.querySelector<HTMLElement>('.f-set__page[data-id="about"]')!.click())
    expect(picked).toEqual(['about'])
    expect(body().scrollTop).toBe(0)
    away()
    draw({ section: 'about' })
    await settle()
    expect(body().scrollTop).toBe(0)
  })

  it('stops putting it back when the user scrolls first', async () => {
    draw()
    body().scrollTop = 420
    away()
    // A box that can't scroll that far yet: it keeps trying until the user takes over.
    room = 100
    draw()
    expect(body().scrollTop).toBe(100)
    body().dispatchEvent(new Event('wheel'))
    room = Infinity
    await settle()
    expect(body().scrollTop).toBe(100)
  })
})
