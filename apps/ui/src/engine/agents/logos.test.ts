import { describe, expect, it } from 'vitest'
import { markUrl, warmMarks } from './logos'

const svgOf = (url: string) => decodeURIComponent(url.slice('data:image/svg+xml,'.length))

describe('provider marks', () => {
  it('draws a mark once it has been warmed, and nothing before', async () => {
    expect(svgOf(markUrl('pi'))).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>')
    await warmMarks(['pi', 'gemini', 'devin', 'no-such-mark', ''])
    for (const mark of ['pi', 'gemini', 'devin', 'no-such-mark', '']) {
      const svg = svgOf(markUrl(mark))
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
      expect(svg).toContain('<path')
    }
    // A key it doesn't know gets the generic mark, as an empty one does.
    expect(markUrl('no-such-mark')).toBe(markUrl(''))
  })
})
