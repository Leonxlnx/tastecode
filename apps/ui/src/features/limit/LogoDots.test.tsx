// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { LogoDots, pictureOf } from './LogoDots'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const look = { backgroundImage: 'none', maskImage: 'none', color: 'rgb(1, 2, 3)', filter: 'none' }

describe('the picture a logo of dots is made from', () => {
  it('is the one the stylesheet draws, in its own colours', () => {
    const backgroundImage = 'url("file:///app/assets/claude-spark.svg")'
    expect(
      pictureOf({ ...look, backgroundImage, maskImage: 'url("file:///app/mono.png")' }),
    ).toEqual({
      src: 'file:///app/assets/claude-spark.svg',
      ink: undefined,
      turned: false,
    })
  })

  it('is turned white where the stylesheet turns it, and takes the text’s colour as a shape', () => {
    const backgroundImage = 'url("a.svg")'
    expect(pictureOf({ ...look, backgroundImage, filter: 'invert(1)' })?.turned).toBe(true)
    const maskImage = String.raw`url("data:image/svg+xml,<svg viewBox=\"0 0 1 1\" d='M(1)'/>")`
    expect(pictureOf({ ...look, maskImage })).toEqual({
      src: `data:image/svg+xml,<svg viewBox="0 0 1 1" d='M(1)'/>`,
      ink: 'rgb(1, 2, 3)',
      turned: false,
    })
  })

  it('is none where nothing is drawn', () => {
    expect(pictureOf(look)).toBeUndefined()
  })
})

describe('LogoDots', () => {
  afterEach(() => document.body.replaceChildren())

  it('is lit as far as it is told, never past its edges, and is not read out', () => {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const lit = (done: number) => {
      act(() => root.render(<LogoDots src="a.svg" done={done} />))
      return host.querySelector('canvas')!.style.getPropertyValue('--done')
    }
    expect([lit(0.3333), lit(-1), lit(7)]).toEqual(['33.3%', '0%', '100%'])
    expect(host.firstElementChild!.getAttribute('aria-hidden')).toBe('true')
    act(() => root.unmount())
  })
})
