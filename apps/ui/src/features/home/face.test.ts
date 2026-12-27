// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_FACE,
  LONGEST_PHRASE,
  MOST_PHRASES,
  normalizeFace,
  PHRASES,
  phrasesOf,
  sameFace,
} from './face'

const fresh = () => {
  vi.resetModules()
  return import('./face')
}
beforeEach(() => localStorage.clear())

describe('a face that was kept', () => {
  it('is the first one where nothing, or nothing that can be read, was kept', () => {
    for (const kept of [null, undefined, 7, 'clock', [], {}])
      expect(normalizeFace(kept)).toEqual(DEFAULT_FACE)
  })

  it('keeps what is right in it and nothing past its limits', () => {
    expect(
      normalizeFace({
        face: 'dots',
        width: 400,
        weight: 12.4,
        size: Number.NaN,
        colour: 'orange',
        words: ['x'.repeat(500), 7, ' '],
        day: 'yes',
        hours24: false,
        more: 1,
      }),
    ).toEqual({
      ...DEFAULT_FACE,
      face: 'dots',
      width: 125,
      weight: 200,
      words: ['x'.repeat(LONGEST_PHRASE)],
      hours24: false,
    })
  })

  it('is one an agent drew only where it says which', () => {
    expect(normalizeFace({ face: 'drawn' }).face).toBe('clock')
    expect(normalizeFace({ face: 'drawn', drawing: 'a' })).toMatchObject({
      face: 'drawn',
      drawing: 'a',
    })
  })

  it('is there again in the next session', async () => {
    const now = await fresh()
    now.setFace({ face: 'braces', colour: 'blue' })
    const next = await fresh()
    expect(next.face()).toEqual({ ...DEFAULT_FACE, face: 'braces', colour: 'blue' })
    expect(sameFace(next.face(), DEFAULT_FACE)).toBe(false)
  })

  it('is told once per change, and follows another window', async () => {
    const own = await fresh()
    own.setFace({ size: DEFAULT_FACE.size })
    expect(localStorage.getItem('yolren.home.face')).toBeNull()
    localStorage.setItem('yolren.home.face', JSON.stringify({ face: 'none' }))
    dispatchEvent(new StorageEvent('storage', { key: 'yolren.home.face' }))
    expect(own.face().face).toBe('none')
  })
})

describe('its words', () => {
  it('are kept without the empty ones, and only so many', () => {
    const words = [' make it nice', '', 'hello ']
    expect(normalizeFace({ words }).words).toEqual(['make it nice', 'hello'])
    const many = Array.from({ length: 20 }, (_, i) => `${i}`)
    expect(normalizeFace({ words: many }).words).toHaveLength(MOST_PHRASES)
  })

  it('are read from how they were kept before: one text with commas', () => {
    const kept = normalizeFace({ words: ' make it nice, ,hello,' })
    expect(kept.words).toEqual(['make it nice', 'hello'])
    expect(sameFace(kept, { ...DEFAULT_FACE, words: ['make it nice', 'hello'] })).toBe(true)
  })

  it('are the app’s own where the person wrote none', () => {
    expect(phrasesOf([])).toBe(PHRASES)
    expect(phrasesOf(['hello'])).toEqual(['hello'])
  })
})
