// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { TitleFit } from './layout'
import { cutTo, measureTitle, titleCut, wholeWords, widthOf } from './words'

/** Fits as many letters as this, the dots counted. */
const letters = (most: number) => (text: string) => text.length <= most

describe('a text that is too long for its line', () => {
  it('stays as it is when it fits', () => {
    expect(wholeWords('Hero copy variations', letters(20))).toBe('Hero copy variations')
  })

  it('ends in dots after a whole word, never inside one', () => {
    const title = 'Why does the transcript jump on resize?'
    const words = title.split(' ')
    for (let most = 4; most < title.length; most++) {
      const shown = wholeWords(title, letters(most))
      expect(shown.length).toBeLessThanOrEqual(most)
      expect(shown.endsWith('…')).toBe(true)
      const kept = shown.slice(0, -1).split(' ')
      expect(kept).toEqual(words.slice(0, kept.length))
    }
  })

  it('leaves no point or comma before the dots', () => {
    expect(wholeWords('Done. The rules, all three, changed', letters(8))).toBe('Done…')
    expect(wholeWords('Done. The rules, all three, changed', letters(17))).toBe('Done. The rules…')
  })

  it('may end after a hyphen, without it', () => {
    expect(wholeWords('analysiere-mal-wieso-hier-der-server', letters(24))).toBe(
      'analysiere-mal-wieso…',
    )
  })

  it('leaves a word that would empty the line to the browser, which cuts it inside', () => {
    const long = 'Donaudampfschifffahrtsgesellschaftskapitän umbenennen'
    expect(wholeWords(long, letters(30))).toBe(long)
    const late = 'Ask Donaudampfschifffahrtsgesellschaftskapitän'
    expect(wholeWords(late, letters(30))).toBe(late)
  })

  it('fits the room it is cut for', () => {
    const face = { family: 'sans-serif', size: 16 }
    const line = 'Rows above the viewport rewrap when the width changes, so they grow and push'
    for (let width = 80; width < 640; width += 7) {
      const shown = cutTo(line, width, face)
      expect(widthOf(shown, face)).toBeLessThanOrEqual(width)
    }
  })

  it('has a title of two lines end on the second', () => {
    const title =
      'Why does the transcript lose its place when an answer streams and the window grows'
    const fit: TitleFit = { size: 48, lines: 2, say: true, cut: true }
    const shown = titleCut(title, fit, 500, 'sans-serif')
    expect(shown.endsWith('…')).toBe(true)
    // Longer than one line of it, and no longer than two.
    const { width } = measureTitle(shown, 'sans-serif')
    expect(width * 48).toBeGreaterThan(500)
    expect(width * 48 * 0.93).toBeLessThan(1000)
  })
})
