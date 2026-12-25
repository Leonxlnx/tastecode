// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let reduced = false
vi.mock('./pages/motion', () => ({ reducedMotion: () => reduced }))
const { Gliding } = await import('./Gliding')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let place: HTMLElement
let glides: string[]
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
const own = { animate: proto['animate'], rect: proto['getBoundingClientRect'] }

beforeEach(() => {
  reduced = false
  glides = []
  // 20 px a line.
  proto['getBoundingClientRect'] = function (this: HTMLElement) {
    return { height: this.querySelectorAll('p').length * 20 }
  }
  proto['animate'] = (frames: { height: string }[]) => {
    glides.push(frames.map((one) => one.height).join(' to '))
    return { finished: new Promise(() => {}), cancel: () => {}, playState: 'finished' }
  }
  place = document.createElement('div')
  document.body.append(place)
  root = createRoot(place)
})
afterEach(() => {
  act(() => root.unmount())
  place.remove()
  proto['animate'] = own.animate
  proto['getBoundingClientRect'] = own.rect
})

const draw = (of: string, lines: number) =>
  act(() =>
    root.render(
      <Gliding of={of}>
        {Array.from({ length: lines }, (_, at) => (
          <p key={at}>line</p>
        ))}
      </Gliding>,
    ),
  )

describe('a box whose parts change', () => {
  it('glides from the height it had, from nothing and back to nothing too', () => {
    draw('', 0)
    draw('form', 3)
    draw('form note', 4)
    draw('', 0)
    expect(glides).toEqual(['0.1px to 60px', '60px to 80px', '80px to 0px'])
  })

  it('leaves alone what grows with the same parts, as a message being typed', () => {
    draw('form', 3)
    draw('form', 5)
    expect(glides).toEqual([])
  })

  it('moves nothing with reduced motion', () => {
    reduced = true
    draw('form', 3)
    draw('form note', 4)
    expect(glides).toEqual([])
  })
})
