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

// The page's scroll box, as the shell draws it (`.nd-body`): a fresh one each time Settings
// comes up, as its tab's page is. Its scroll place is a plain number here.
let root: Root
let body: HTMLElement
const draw = (props: { section?: 'general' | 'shortcuts' | 'about'; run?: number } = {}) => {
  body = document.createElement('div')
  body.className = 'nd-body yl-page'
  let top = 0
  Object.defineProperty(body, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value
      body.dispatchEvent(new Event('scroll'))
    },
  })
  body.scrollTo = ((to: ScrollToOptions) => (body.scrollTop = to.top ?? 0)) as typeof body.scrollTo
  document.body.append(body)
  root = createRoot(body)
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
  body.remove()
}
const settle = () => act(async () => new Promise((done) => setTimeout(done, 40)))

beforeEach(() => forgetSettingsScroll())
afterEach(() => {
  if (body.isConnected) away()
})

describe('Settings comes back where it was scrolled', () => {
  it('drawn afresh on the same section, it is put back', async () => {
    draw()
    body.scrollTop = 420
    away()
    draw()
    await settle()
    expect(body.scrollTop).toBe(420)
  })

  it('starts at the top for a place that names a section (a new ask)', async () => {
    draw()
    body.scrollTop = 420
    away()
    draw({ run: 1 })
    await settle()
    expect(body.scrollTop).toBe(0)
  })

  it('starts another section at its top, and says which one was picked', async () => {
    const picked = draw()
    body.scrollTop = 420
    const about = [...body.querySelectorAll('nav button')].find(
      (one) => one.textContent?.trim() === 'About',
    ) as HTMLElement
    act(() => about.click())
    expect(picked).toEqual(['about'])
    expect(body.scrollTop).toBe(0)
    away()
    draw({ section: 'about' })
    await settle()
    expect(body.scrollTop).toBe(0)
  })

  it('stops putting it back when the user scrolls first', async () => {
    draw()
    body.scrollTop = 420
    away()
    // A box that can't scroll that far yet: it keeps trying until the user takes over.
    let top = 0
    body = document.createElement('div')
    body.className = 'nd-body'
    let tall = false
    Object.defineProperty(body, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => (top = tall ? value : Math.min(value, 100)),
    })
    body.scrollTo = (() => {}) as typeof body.scrollTo
    document.body.append(body)
    root = createRoot(body)
    act(() => root.render(<Settings section="shortcuts" run={0} onClose={() => {}} />))
    expect(body.scrollTop).toBe(100)
    body.dispatchEvent(new Event('wheel'))
    tall = true
    await settle()
    expect(body.scrollTop).toBe(100)
  })
})
