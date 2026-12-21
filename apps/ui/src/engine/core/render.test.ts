// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { softRendering } from './render'

const canvas = (context: unknown, seen: unknown[] = []) =>
  (() => ({
    getContext: (kind: string, options: unknown) => {
      seen.push([kind, options])
      if (context instanceof Error) throw context
      return context
    },
  })) as unknown as () => HTMLCanvasElement

describe('drawing in software', () => {
  it('is what no WebGL context without a performance caveat means', () => {
    const seen: unknown[] = []
    expect(softRendering(canvas(null, seen))).toBe(true)
    expect(seen).toEqual([['webgl', { failIfMajorPerformanceCaveat: true }]])
  })

  it('is not the case with a GPU context, which is given back at once', () => {
    let lost = 0
    const gl = { getExtension: () => ({ loseContext: () => lost++ }) }
    expect(softRendering(canvas(gl))).toBe(false)
    expect(lost).toBe(1)
  })

  it('is assumed when asking throws', () => {
    expect(softRendering(canvas(new Error('no canvas')))).toBe(true)
  })
})
