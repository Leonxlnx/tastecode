// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { ms, placeFlock, spotsOf, stillMotion, wordsOut, type Spot } from './motion'

const rect = (left: number, top: number, width: number, height = width) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect

type Animate = (keyframes: Keyframe[], options: KeyframeAnimationOptions) => Animation

function fakeAnimate() {
  const calls: { el: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = []
  const animate: Animate = function (this: Element, keyframes, options) {
    calls.push({ el: this, keyframes, options })
    return {} as Animation
  }
  Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true })
  return calls
}

const own = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')

afterEach(() => {
  if (own) Object.defineProperty(Element.prototype, 'animate', own)
  else delete (Element.prototype as { animate?: unknown }).animate
  document.body.innerHTML = ''
})

describe('the first start moves', () => {
  it('is still where the page cannot animate', () => {
    Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true })
    expect(stillMotion()).toBe(true)
  })

  it('reads a length token in seconds as the built stylesheet writes it', () => {
    document.documentElement.style.setProperty('--f-test-a', '.26s')
    document.documentElement.style.setProperty('--f-test-b', '380ms')
    expect(ms('--f-test-a', 1)).toBeCloseTo(260)
    expect(ms('--f-test-b', 1)).toBe(380)
    expect(ms('--f-test-none', 7)).toBe(7)
  })

  it('finds each slot as a centre and a size in the layer', () => {
    const layer = document.createElement('div')
    layer.getBoundingClientRect = () => rect(10, 20, 1000)
    const step = document.createElement('div')
    const slot = document.createElement('span')
    slot.dataset.slot = 'codex'
    slot.getBoundingClientRect = () => rect(110, 220, 36)
    step.append(slot)
    expect(spotsOf(step, layer).get('codex')).toEqual({ x: 118, y: 218, size: 36 })
  })

  it('moves a mark to its new place and lets one without a place go', () => {
    const calls = fakeAnimate()
    const a = document.createElement('span')
    const b = document.createElement('span')
    document.body.append(a, b)
    const kept = new Map<string, Spot | null>([
      ['a', { x: 100, y: 100, size: 40 }],
      ['b', { x: 200, y: 100, size: 40 }],
    ])
    placeFlock(
      new Map([
        ['a', a],
        ['b', b],
      ]),
      new Map([['a', { x: 300, y: 140, size: 20 }]]),
      kept,
      'move',
    )
    expect(a.style.transform).toBe('translate(280px, 120px) scale(0.5)')
    expect(b.style.opacity).toBe('0')
    expect(kept.get('b')).toBeNull()
    expect(calls.map((one) => one.el)).toEqual([a, b])
  })

  it('leaves the old words as a still copy without ids or slots', () => {
    const calls = fakeAnimate()
    const layer = document.createElement('div')
    layer.getBoundingClientRect = () => rect(0, 0, 1000)
    const step = document.createElement('div')
    step.innerHTML = '<h1 id="t">Title</h1><span data-slot="codex"></span>'
    step.getBoundingClientRect = () => rect(200, 100, 560, 400)
    document.body.append(layer, step)
    const copy = wordsOut(step, layer, 1)
    expect(copy.querySelector('[id]')).toBeNull()
    expect(copy.querySelector('[data-slot]')).toBeNull()
    expect(copy.style.left).toBe('200px')
    expect(calls[0]!.keyframes[1]).toMatchObject({ opacity: 0, transform: 'translateX(-12px)' })
  })
})
