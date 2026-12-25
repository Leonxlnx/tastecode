// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFieldGlide } from './field-glide'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let resized = () => {}
let root: Root
let host: HTMLElement
const size = { height: 46, width: 600 }
const went: string[] = []

function Box() {
  const field = useRef<HTMLDivElement>(null)
  useFieldGlide(field)
  return (
    <div>
      <div ref={field} />
    </div>
  )
}

beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(then: () => void) {
        resized = then
      }
      observe() {}
      disconnect() {}
    },
  )
  Object.assign(size, { height: 46, width: 600 })
  went.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<Box />))
  const box = host.firstElementChild as HTMLElement
  Object.defineProperty(box.firstElementChild, 'offsetHeight', { get: () => size.height })
  Object.defineProperty(box.firstElementChild, 'offsetWidth', { get: () => size.width })
  box.animate = ((frames: Keyframe[]) => {
    went.push(frames.map((frame) => frame['height']).join(' to '))
    return { playState: 'finished', cancel: () => {} } as Animation
  }) as typeof box.animate
  resized()
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('the chat box as its text grows', () => {
  it('glides to a new height, up a line and back when it is emptied', () => {
    expect(went).toEqual([])
    size.height = 67
    resized()
    size.height = 46
    resized()
    expect(went).toEqual(['46px to 67px', '67px to 46px'])
  })

  it('takes a new width at once, and one that was out of sight', () => {
    size.width = 400
    size.height = 67
    resized()
    size.height = 0
    resized()
    size.height = 67
    resized()
    expect(went).toEqual([])
  })
})
