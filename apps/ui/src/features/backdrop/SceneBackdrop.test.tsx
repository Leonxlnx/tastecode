// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const canvas = vi.hoisted(() => ({
  made: [] as { alive: boolean; ended: boolean; onFirst?: () => void }[],
  works: true,
  asked: 0,
}))
vi.mock('./live', () => ({
  cueGround: () => undefined,
  LiveCanvas: {
    create: () => {
      if (!canvas.works) return null
      const one = {
        alive: false,
        ended: false,
        live: (alive: boolean) => void (one.alive = alive),
        dispose: () => void (one.ended = true),
      }
      canvas.made.push(one)
      return one
    },
  },
}))
import { SceneBackdrop } from './SceneBackdrop'
import { SCENES } from './scenes'

let page: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  canvas.made = []
  canvas.works = true
  canvas.asked = 0
  SCENES.dunes.live = async () => {
    canvas.asked += 1
    return () => ({ draw: () => undefined })
  }
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
})

const show = (props: { living?: boolean; moving?: boolean }) =>
  act(async () => root.render(<SceneBackdrop id="dunes" look="dark" {...props} />))
/** The picture arrives and is decoded. */
const arrive = () =>
  act(async () => {
    const img = page.querySelector('img')!
    img.decode = async () => undefined
    img.dispatchEvent(new Event('load'))
  })
const gl = () => page.querySelector<HTMLCanvasElement>('canvas')

describe('a picture of the app’s', () => {
  it('shows the still first, and fetches its living layer only once someone is at the window', async () => {
    await show({ living: true })
    expect(page.querySelector('img')?.dataset['ready']).toBeUndefined()
    await arrive()
    expect(page.querySelector('img')?.dataset['ready']).toBe('true')
    expect(canvas.asked).toBe(0)
    await show({ living: true, moving: true })
    expect(canvas.asked).toBe(1)
    // Over the still, unseen until it has drawn the same picture.
    expect(gl()?.dataset['ready']).toBeUndefined()
    expect(canvas.made[0]).toMatchObject({ alive: true })
    canvas.made[0]!.onFirst!()
    expect(gl()?.dataset['ready']).toBe('true')
  })

  it('stands the moment nobody is there, with the same canvas for when they are back', async () => {
    await show({ living: true, moving: true })
    await arrive()
    await show({ living: true, moving: false })
    expect(canvas.made).toHaveLength(1)
    expect(canvas.made[0]!.alive).toBe(false)
    await show({ living: true, moving: true })
    expect(canvas.made).toHaveLength(1)
    expect(canvas.made[0]!.alive).toBe(true)
  })

  it('is only the still where it may not move', async () => {
    await show({ moving: true })
    await arrive()
    expect(canvas.asked).toBe(0)
    expect(gl()).toBeNull()
  })

  it('leaves the still without WebGL, after a lost context, and when its maps do not arrive', async () => {
    canvas.works = false
    await show({ living: true, moving: true })
    await arrive()
    expect(gl()).toBeNull()
    expect(page.querySelector('img')?.dataset['ready']).toBe('true')

    canvas.works = true
    await show({ living: false })
    await show({ living: true, moving: true })
    canvas.made[0]!.onFirst!()
    gl()!.dispatchEvent(new Event('webglcontextlost'))
    expect(gl()!.dataset['ready']).toBeUndefined()

    await show({ living: false })
    SCENES.dunes.live = () => Promise.reject(new Error('gone'))
    await show({ living: true, moving: true })
    expect(gl()).toBeNull()
    expect(page.querySelector('img')).not.toBeNull()
  })

  it('gives everything back when the page is left or Motion is turned off', async () => {
    await show({ living: true, moving: true })
    await arrive()
    await show({ living: false })
    expect(canvas.made[0]!.ended).toBe(true)
    expect(gl()).toBeNull()
  })
})
