import { describe, expect, it } from 'vitest'
import { classicWords } from './classic'

/** As 0.5.1 wrote them (its composer-chips.ts). */
const chip = (mark: string, name: string) => `\u2003\u2060${mark}${name}\u2060`
const SKILL = '\u2061'
const SERVER = '\u2062'
const COMMAND = '\u2063'
const SLASH_SKILL = '\u2064'

describe('the words of a 0.5.1 draft', () => {
  it('have the sign of every picked skill, server and command again', () => {
    expect(classicWords(`Use ${chip(SKILL, 'docs')} and ${chip(SERVER, 'linear')}`, [])).toBe(
      'Use $docs and @linear',
    )
    expect(classicWords(`${chip(COMMAND, 'review')} this`, [])).toBe('/review this')
    expect(classicWords(`${chip(SLASH_SKILL, 'cook')}`, [])).toBe('/cook')
  })

  it('keep each apart from what stood right against it', () => {
    expect(classicWords(`use${chip(SKILL, 'cook')}${chip(SKILL, 'docs')}now.`, [])).toBe(
      'use $cook $docs now.',
    )
    expect(classicWords(`(${chip(SKILL, 'docs')}).`, [])).toBe('($docs).')
    for (const rest of ['-x', '_x', '/a', '.md', ':3000', '(a)'])
      expect(classicWords(chip(SKILL, 'docs') + rest, [])).toBe(`$docs ${rest}`)
    for (const rest of ['.', ', then', '? No', '"'])
      expect(classicWords(chip(SKILL, 'docs') + rest, [])).toBe(`$docs${rest}`)
  })

  it('have nothing left of one that was cut through', () => {
    expect(classicWords('a \u2003\u2060b\u2061', [])).toBe('a b')
  })

  it('start with what an older draft kept beside them', () => {
    const picked = [{ kind: 'skill', name: 'docs', token: '$docs' }, { token: 1 }, null]
    expect(classicWords('', picked)).toBe('$docs ')
    expect(classicWords('write it', picked)).toBe('$docs write it')
    expect(classicWords('plain', undefined)).toBe('plain')
  })
})
