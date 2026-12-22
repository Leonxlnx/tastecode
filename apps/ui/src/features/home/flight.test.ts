// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { carryOff, flyTitle, homeLeaves } from './flight'

let ends: (() => void)[]

beforeEach(() => {
  ends = []
  Element.prototype.animate = () =>
    ({ finished: new Promise<void>((done) => ends.push(done)) }) as unknown as Animation
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 1600,
  })
  document.body.innerHTML = `
    <div class="nd">
      <div class="nd-body" data-on="">
        <section class="f-home"><div class="f-home__stage"><b class="f-home__title">A chat</b></div></section>
      </div>
    </div>`
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const find = (selector: string) => document.querySelector<HTMLElement>(selector)
const settle = async () => {
  for (const end of ends) end()
  await Promise.resolve()
  await Promise.resolve()
}

describe('New chat’s leaving', () => {
  it('leaves its drawing behind the chat that opens, out of reach, and then nothing', async () => {
    homeLeaves()
    carryOff(find('.f-home')!, { x: 100, y: 100 })
    const layer = find('.nd-body > .f-home-leave')!
    expect(layer.querySelector('.f-home__stage')).toBeTruthy()
    expect(layer.getAttribute('aria-hidden')).toBe('true')
    expect(layer.inert).toBe(true)
    await settle()
    expect(find('.f-home-leave')).toBeNull()
  })

  it('leaves nothing when the page goes for another reason', () => {
    carryOff(find('.f-home')!, { x: 100, y: 100 })
    expect(find('.f-home-leave')).toBeNull()
  })
})

describe('a title on its way to its chat', () => {
  const frame = () => new Promise((done) => requestAnimationFrame(done))

  it('goes to the title at the top of the chat, as a copy that is then gone', async () => {
    flyTitle(find('.f-home__title')!)
    expect(find('.nd > .f-home-flight')!.textContent).toBe('A chat')
    find('.nd-body')!.innerHTML =
      '<header><div class="yl-thread__title">A chat</div><i>website</i></header>'
    await frame()
    await frame()
    // One copy as the band has it, one as the chat has it: the second is there at the end.
    expect(document.querySelectorAll('.f-home-flight')).toHaveLength(2)
    await settle()
    expect(find('.f-home-flight')).toBeNull()
  })

  it('leaves the band its title, also when the page stays where it is', async () => {
    const title = find('.f-home__title')!
    find('.nd')!.insertAdjacentHTML(
      'beforeend',
      '<div class="nd-body" data-on=""><h1 class="yl-thread__title">A chat</h1></div>',
    )
    flyTitle(title)
    expect(title.style.opacity).toBe('0')
    await frame()
    await frame()
    await settle()
    expect(title.style.opacity).toBe('')
  })

  it('gives up on a chat that does not come, and shows the band’s title again', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame'] })
    const title = find('.f-home__title')!
    flyTitle(title)
    for (let i = 0; i < 70; i += 1) vi.advanceTimersToNextFrame()
    expect(find('.f-home-flight')).toBeNull()
    expect(title.style.opacity).toBe('')
  })
})
