import { describe, expect, it } from 'vitest'
import { SCENES } from './scenes'

describe('the part of a picture a window shows', () => {
  it('goes smoothly from the sand in a tall window to the sky in a wide one', () => {
    const down = (shape: number) => SCENES.dunes.focus(shape)[1]
    expect([0.5, 1.2, 1.37, 1.7, 2.3, 4].map(down)).toEqual([0.3, 0.3, 0.2, 0.09, 0.14, 0.14])
    // Dragging the window's edge never makes the picture jump.
    for (let shape = 0.6; shape < 3; shape += 0.01)
      expect(Math.abs(down(shape + 0.01) - down(shape))).toBeLessThan(0.01)
  })
})
