import { describe, expect, it } from 'vitest'
import {
  BAYER,
  COLUMN_DEPTH,
  FIELD_LEVELS,
  FIELD_LOOK,
  FIELD_RISE,
  MAX_CELLS,
  REST_AFTER_MS,
  SIDE_GAIN_TRANSLUCENT,
  columnGain,
  ditherStep,
  drawField,
  fieldLayout,
  fieldMoves,
  fieldScratch,
} from './app-background-field.js'

describe('the field layout', () => {
  it('keeps the cell while the window fits the cap and widens it past that', () => {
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
  function frame(rise: number, seconds = 0) {
    const cols = 120
    const rows = 80
    const data = new Uint8ClampedArray(cols * rows * 4)
    expect(drawField(data, cols, rows, seconds, { ...FIELD_LOOK, rise }, fieldScratch())).toBe(true)
    const lit = (from: number, to: number) => {
      let count = 0
      for (let y = from; y < to; y++)
        for (let x = 0; x < cols; x++) if (data[(y * cols + x) * 4 + 3]! > 0) count++
      return count
    }
    return { data, lit, cols, rows }
  }

  it('leaves the window above the rise empty and lights its foot', () => {
    const chat = frame(FIELD_RISE.chat)
    expect(chat.lit(0, Math.floor(chat.rows * (1 - FIELD_RISE.chat)) - 2)).toBe(0)
    expect(chat.lit(chat.rows - 12, chat.rows)).toBeGreaterThan(100)
  })

  it('reaches further up behind the new-chat page than under a chat', () => {
    const chat = frame(FIELD_RISE.chat)
    const home = frame(FIELD_RISE.home)
    expect(home.lit(0, home.rows)).toBeGreaterThan(chat.lit(0, chat.rows))
  })

  it('never fills a patch: no cell reaches the last dither step', () => {
    const { data } = frame(FIELD_RISE.home, 40)
    let top = 0
    for (let i = 3; i < data.length; i += 4) top = Math.max(top, data[i]!)
    expect(top).toBeLessThan(255)
    expect(top).toBeGreaterThan(0)
  })

  it('keeps the reading column of a chat clear and leaves the light beside it', () => {
    const cols = 240
    const rows = 150
    const draw = (column?: { center: number; half: number; feather: number; depth: number }) => {
      const data = new Uint8ClampedArray(cols * rows * 4)
      drawField(
        data,
        cols,
        rows,
        0,
        { ...FIELD_LOOK, rise: FIELD_RISE.chat, column },
        fieldScratch(),
      )
      const lit = (from: number, to: number) => {
        let count = 0
        for (let y = 0; y < rows; y++)
          for (let x = from; x < to; x++) if (data[(y * cols + x) * 4 + 3]! > 0) count++
        return count
      }
      return lit
    }
    const open = draw()
    const clear = draw({ center: 0.6, half: 0.2, feather: 0.05, depth: COLUMN_DEPTH })
    // Inside the column far fewer cells are lit; well outside it nothing changes.
    expect(clear(120, 168)).toBeLessThan(open(120, 168) * 0.5)
    expect(clear(0, 60)).toBe(open(0, 60))
  })

  it('takes the light away at the middle of the column and gives it all back past its feather', () => {
    const column = { center: 0.5, half: 0.2, feather: 0.1, depth: COLUMN_DEPTH }
    expect(columnGain(0.5, column)).toBeCloseTo(1 - COLUMN_DEPTH)
    expect(columnGain(0.69, column)).toBeCloseTo(1 - COLUMN_DEPTH)
    expect(columnGain(0.81, column)).toBe(1)
    expect(columnGain(0.5, undefined)).toBe(1)
    expect(columnGain(0.5, { ...column, depth: 0 })).toBe(1)
  })

  it('draws nothing past the stage, where the gutter and the workspace pane lie', () => {
    const cols = 240
    const rows = 150
    const data = new Uint8ClampedArray(cols * rows * 4)
    drawField(
      data,
      cols,
      rows,
      0,
      { ...FIELD_LOOK, rise: FIELD_RISE.home, end: 0.5 },
      fieldScratch(),
    )
    let inside = 0
    let past = 0
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        if (data[(y * cols + x) * 4 + 3]! === 0) continue
        if (x < 120) inside++
        else past++
      }
    expect(inside).toBeGreaterThan(100)
    expect(past).toBe(0)
  })

  it('holds the light back beside the stage where the sidebar is thinner than it', () => {
    const cols = 240
    const rows = 150
    const lit = (sideGain: number) => {
      const data = new Uint8ClampedArray(cols * rows * 4)
      const look = { ...FIELD_LOOK, rise: FIELD_RISE.home, start: 0.25, sideGain }
      drawField(data, cols, rows, 0, look, fieldScratch())
      let side = 0
      let stage = 0
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++) {
          const alpha = data[(y * cols + x) * 4 + 3]!
          if (x < 56) side += alpha
          else if (x >= 64) stage += alpha
        }
      return { side, stage }
    }
    const solid = lit(1)
    const translucent = lit(SIDE_GAIN_TRANSLUCENT)
    expect(translucent.side).toBeLessThan(solid.side * 0.6)
    expect(translucent.stage).toBe(solid.stage)
  })

  it('refuses a buffer of another size', () => {
    const data = new Uint8ClampedArray(16)
    expect(drawField(data, 10, 10, 0, { ...FIELD_LOOK, rise: 0.5 }, fieldScratch())).toBe(false)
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
