import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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

// The gradient and the pattern, in both looks, once all had the same small picture in Settings.
it('has a small picture of its own for every background and look', () => {
  const folder = fileURLToPath(new URL('../../assets/backdrop/', import.meta.url))
  const small = readdirSync(folder).filter((name) => name.endsWith('-small.webp'))
  expect(small).toHaveLength(12)
  expect(new Set(small.map((name) => readFileSync(folder + name, 'base64'))).size).toBe(12)
})
