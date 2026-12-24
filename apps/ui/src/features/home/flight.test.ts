// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { carryOff, filmOf, flyTitle, FRAMES, homeLeaves, type Leaving } from './flight'

const BEND: Leaving = { x: 100, y: 100, cell: 4, ground: [16, 16, 17] }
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
    carryOff(find('.f-home')!, BEND)
    const layer = find('.nd-body > .f-home-leave')!
    expect(layer.querySelector('.f-home__stage')).toBeTruthy()
    expect(layer.getAttribute('aria-hidden')).toBe('true')
    expect(layer.inert).toBe(true)
    await settle()
    expect(find('.f-home-leave')).toBeNull()
  })

  it('leaves nothing when the page goes for another reason', () => {
    carryOff(find('.f-home')!, BEND)
    expect(find('.f-home-leave')).toBeNull()
  })

  it('goes cell by cell from the bend outwards, and every cell stays gone', () => {
    const { columns, rows, pixels } = filmOf(400, 320, BEND)
    expect([columns, rows]).toEqual([100, 80])
    const covered = (frame: number, near: boolean) => {
      let count = 0
      for (let row = 0; row < rows; row++)
        for (let column = 0; column < columns; column++) {
          const close = Math.hypot(column * 4 - 100, row * 4 - 100) < 120
          if (close === near && pixels[((frame * rows + row) * columns + column) * 4 + 3]) count++
        }
      return count
    }
    for (let frame = 1; frame < FRAMES; frame++)
      for (let at = 0; at < columns * rows; at++) {
        const alpha = (which: number) => pixels[(which * columns * rows + at) * 4 + 3]!
        expect(alpha(frame)).toBeGreaterThanOrEqual(alpha(frame - 1))
      }
    expect(covered(3, true)).toBeGreaterThan(0)
    expect(covered(3, false)).toBeLessThan(covered(3, true))
    // The last picture is the plain page.
    expect(covered(FRAMES - 1, true) + covered(FRAMES - 1, false)).toBe(columns * rows)
    expect(Array.from(pixels.slice(-4))).toEqual([16, 16, 17, 255])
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
    // One title on its way, never two over each other.
    expect(document.querySelectorAll('.f-home-flight')).toHaveLength(1)
    await settle()
    expect(find('.f-home-flight')).toBeNull()
  })

  it('takes its band along, in one colour from end to end, until that has closed', async () => {
    find('.f-home__stage')!.innerHTML = `
      <div class="f-home__shape" style="background: linear-gradient(90deg, rgb(20, 30, 40) 800px, transparent 800px)"></div>
      <div data-slot="0"><div class="f-home__words"><b class="f-home__title">A chat</b></div></div>`
    flyTitle(find('.f-home__title')!)
    expect(find('.nd > .f-home-carry')!.style.background).toBe('rgb(20, 30, 40)')
    find('.nd-body')!.innerHTML =
      '<header class="yl-thread__head"><div class="yl-thread__title">A chat</div></header>'
    await frame()
    await frame()
    await settle()
    expect(find('.f-home-carry')).toBeNull()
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
