// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { captureCarry, carryIn, echoOut, ms, stillMotion } from './motion'

const rect = (left: number, top: number, width: number, height = width) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect

function markAt(key: string, box: DOMRect) {
  const el = document.createElement('span')
  el.dataset.carry = key
  el.getBoundingClientRect = () => box
  return el
}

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

  it('flies a carried mark from its old place and size to its new one', () => {
    const calls = fakeAnimate()
    const before = document.createElement('div')
    before.append(markAt('agent:codex', rect(100, 200, 52)))
    const carried = captureCarry(before)
    const after = document.createElement('div')
    after.append(markAt('agent:codex', rect(40, 300, 36)), markAt('agent:grok', rect(0, 0, 36)))
    expect(carryIn(after, carried)).toEqual(['agent:codex'])
    expect(calls).toHaveLength(1)
    // Centre to centre: (126, 226) to (58, 318); 52 px onto 36 px.
    expect(calls[0]!.keyframes[0]!.transform).toBe(`translate(68px, -92px) scale(${52 / 36})`)
    expect(calls[0]!.keyframes[1]!.transform).toBe('none')
  })

  it('leaves a still copy without ids that moves off the way the person goes', () => {
    const calls = fakeAnimate()
    const layer = document.createElement('div')
    layer.getBoundingClientRect = () => rect(0, 0, 1000)
    const step = document.createElement('div')
    step.innerHTML = '<h1 id="t">Title</h1>'
    step.getBoundingClientRect = () => rect(200, 100, 560, 400)
    document.body.append(layer, step)
    const copy = echoOut(step, layer, 1)
    expect(copy.querySelector('[id]')).toBeNull()
    expect(copy.style.left).toBe('200px')
    expect(layer.contains(copy)).toBe(true)
    expect(calls[0]!.keyframes[1]).toMatchObject({ opacity: 0, transform: 'translateX(-36px)' })
  })
})
