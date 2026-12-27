// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { atRest, heightOf } from './glide'

const SHEET = [40, 60.5, 200, 100] as const
const ROW = [48, 110.5, 180, 28] as const

/** A sheet and a row in it, drawn at `scale` out of the point 24, 100 of the sheet. */
function sheetAt(scale: string) {
  const by = parseFloat(scale) || 1
  const x = SHEET[0] + 24
  const y = SHEET[1] + 100
  const drawn = ([left, top, width, height]: typeof SHEET | typeof ROW) =>
    new DOMRect(x + (left - x) * by, y + (top - y) * by, width * by, height * by)
  const sheet = document.createElement('div')
  sheet.className = 'yl-dd'
  const row = document.createElement('div')
  sheet.append(row)
  document.body.append(sheet)
  sheet.getBoundingClientRect = () => drawn(SHEET)
  row.getBoundingClientRect = () => drawn(ROW)
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    scale,
    transformOrigin: '24px 100px',
  } as CSSStyleDeclaration)
  return { sheet, row }
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('measuring a menu that is still opening', () => {
  it.each(['0.96', '0.5', 'none'])('says its size and places at rest, drawn at %s', (scale) => {
    const { sheet, row } = sheetAt(scale)
    const said = (box: DOMRect) =>
      [box.left, box.top, box.width, box.height].map((one) => Math.round(one * 1000) / 1000)
    expect(heightOf(row)).toBeCloseTo(ROW[3])
    expect(said(atRest(sheet))).toEqual(SHEET)
    expect(said(atRest(sheet, row))).toEqual(ROW)
  })
})
