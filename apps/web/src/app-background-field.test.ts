import { describe, expect, it } from 'vitest'
import {
  BAND_RISE,
  BAYER,
  COLUMN_DEPTH,
  FIELD_LEVELS,
  FIELD_LOOK,
  FIELD_RISE,
  MAX_CELLS,
  REST_AFTER_MS,
  columnGain,
  ditherStep,
  drawField,
  fieldLayout,
  fieldMoves,
  fieldScratch,
  type FieldLook,
} from './app-background-field.js'

describe('the field layout', () => {
  it('keeps the cell while the stage fits the cap and widens it past that', () => {
    expect(fieldLayout(600, 400)).toEqual({ cell: 6, cols: 100, rows: 67 })
    const wide = fieldLayout(2560, 1440)
    expect(wide.cell).toBeGreaterThan(6)
    expect(wide.cols * wide.rows).toBeLessThanOrEqual(MAX_CELLS)
    expect(wide.cols * wide.cell).toBeGreaterThanOrEqual(2560)
    expect(wide.rows * wide.cell).toBeGreaterThanOrEqual(1440)
  })
})

describe('the dither', () => {
  it('has thresholds from -0.5 up to, not including, 0.5, each once', () => {
    expect(new Set(BAYER).size).toBe(64)
    expect(Math.min(...BAYER)).toBe(-0.5)
    expect(Math.max(...BAYER)).toBeLessThan(0.5)
  })

  it('lights no cell without light and every cell fully at full light', () => {
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        expect(ditherStep(0, x, y)).toBe(0)
        expect(ditherStep(1, x, y)).toBe(FIELD_LEVELS)
      }
  })

  it('keeps the mean of the steps at the light it dithers', () => {
    let sum = 0
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) sum += ditherStep(0.3, x, y)
    expect(sum / 64 / FIELD_LEVELS).toBeCloseTo(0.3, 1)
  })
})

describe('a frame', () => {
  const cols = 180
  const rows = 120

  function frame(look: Partial<FieldLook> & Pick<FieldLook, 'home'>, seconds = 0) {
    const data = new Uint8ClampedArray(cols * rows * 4)
    expect(drawField(data, cols, rows, seconds, { ...FIELD_LOOK, ...look }, fieldScratch())).toBe(
      true,
    )
    const lit = (rowFrom: number, rowTo: number, colFrom = 0, colTo = cols) => {
      let count = 0
      for (let y = rowFrom; y < rowTo; y++)
        for (let x = colFrom; x < colTo; x++) if (data[(y * cols + x) * 4 + 3]! > 0) count++
      return count
    }
    const light = () => {
      let sum = 0
      for (let i = 3; i < data.length; i += 4) sum += data[i]!
      return sum
    }
    return { data, lit, light }
  }

  it('under a chat leaves the stage above the band empty and lights its foot', () => {
    const chat = frame({ home: FIELD_RISE.chat })
    expect(chat.lit(0, Math.floor(rows * (1 - BAND_RISE)) - 2)).toBe(0)
    expect(chat.lit(rows - 12, rows)).toBeGreaterThan(100)
  })

  it('covers the whole stage behind the new-chat page, as Sable does', () => {
    const home = frame({ home: FIELD_RISE.home })
    // Light in every third of the stage's height, and well over half of all cells lit.
    expect(home.lit(0, rows / 3)).toBeGreaterThan((cols * rows) / 9)
    expect(home.lit(rows / 3, (2 * rows) / 3)).toBeGreaterThan((cols * rows) / 9)
    expect(home.lit((2 * rows) / 3, rows)).toBeGreaterThan((cols * rows) / 9)
    expect(home.lit(0, rows)).toBeGreaterThan(cols * rows * 0.5)
  })

  it('stays ember: no cell goes past the ramp where it turns orange and cream', () => {
    const { data } = frame({ home: FIELD_RISE.home }, 40)
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue
      // A hue with red on top and little blue; green well under red.
      expect(data[i]).toBe(255)
      expect(data[i + 1]!).toBeLessThan(140)
      expect(data[i + 2]!).toBeLessThan(60)
    }
  })

  it('draws the cells fainter as Dim takes strength away, and nothing at none', () => {
    const full = frame({ home: 1, strength: 1 }).light()
    const half = frame({ home: 1, strength: 0.5 }).light()
    expect(half).toBeLessThan(full * 0.6)
    expect(half).toBeGreaterThan(full * 0.4)
    expect(frame({ home: 1, strength: 0 }).light()).toBe(0)
  })

  it('keeps the reading column of a chat clear and leaves the light beside it', () => {
    const open = frame({ home: 0 })
    const clear = frame({
      home: 0,
      column: { center: 0.6, half: 0.2, feather: 0.05, depth: COLUMN_DEPTH },
    })
    // Inside the column far fewer cells are lit; well outside it nothing changes.
    expect(clear.lit(0, rows, 90, 126)).toBeLessThan(open.lit(0, rows, 90, 126) * 0.5)
    expect(clear.lit(0, rows, 0, 45)).toBe(open.lit(0, rows, 0, 45))
  })

  it('takes the light away at the middle of the column and gives it all back past its feather', () => {
    const column = { center: 0.5, half: 0.2, feather: 0.1, depth: COLUMN_DEPTH }
    expect(columnGain(0.5, column)).toBeCloseTo(1 - COLUMN_DEPTH)
    expect(columnGain(0.69, column)).toBeCloseTo(1 - COLUMN_DEPTH)
    expect(columnGain(0.81, column)).toBe(1)
    expect(columnGain(0.5, undefined)).toBe(1)
    expect(columnGain(0.5, { ...column, depth: 0 })).toBe(1)
  })

  it('refuses a buffer of another size', () => {
    const data = new Uint8ClampedArray(16)
    expect(drawField(data, 10, 10, 0, { ...FIELD_LOOK, home: 0 }, fieldScratch())).toBe(false)
  })
})

describe('when the field moves', () => {
  const here = { sinks: 1, focused: true, hidden: false, reducedMotion: false, sinceInputMs: 0 }

  it('moves while someone is here and touched the app recently', () => {
    expect(fieldMoves(here)).toBe(true)
    expect(fieldMoves({ ...here, sinceInputMs: REST_AFTER_MS - 1 })).toBe(true)
  })

  it('rests without input, in the background, hidden, with reduced motion or without a canvas', () => {
    expect(fieldMoves({ ...here, sinceInputMs: REST_AFTER_MS })).toBe(false)
    expect(fieldMoves({ ...here, focused: false })).toBe(false)
    expect(fieldMoves({ ...here, hidden: true })).toBe(false)
    expect(fieldMoves({ ...here, reducedMotion: true })).toBe(false)
    expect(fieldMoves({ ...here, sinks: 0 })).toBe(false)
  })
})
