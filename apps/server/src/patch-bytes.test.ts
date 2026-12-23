import { describe, expect, it } from 'vitest'
import { decodePatch, encodePatch, shownPatch } from './patch-bytes.js'

describe('a patch as text that holds every byte', () => {
  it('is plain text for UTF-8', () => {
    const text = '-Gr\u00fc\u00dfe \u{1f600} \ufffd\n+x\n'
    expect(decodePatch(Buffer.from(text, 'utf8'))).toBe(text)
    expect(encodePatch(text)).toEqual(Buffer.from(text, 'utf8'))
    expect(shownPatch(text)).toBe(text)
  })

  it('gives back any bytes, between letters that are UTF-8', () => {
    const bytes = Buffer.concat([
      Buffer.from('+\u{1f600}\u00fc', 'utf8'),
      Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 7) % 256)),
      Buffer.from([0xed, 0xa0, 0x80, 0xc3, 0x0a, 0xe2, 0x82, 0x0a, 0xf0, 0x9f]),
      Buffer.from('\n-\u20ac\n', 'utf8'),
    ])
    const text = decodePatch(bytes)
    expect(encodePatch(text)).toEqual(bytes)
    expect(shownPatch(text)).toBe(bytes.toString('utf8'))
    expect(text).toContain('\u{1f600}\u00fc')
    expect(text.endsWith('\n-\u20ac\n')).toBe(true)
  })
})
