import { describe, expect, it } from 'vitest'
import { spellings, tokenFor, tokensIn } from './tokens'

const found = (text: string) => tokensIn(text).map((one) => one.token)

describe('a name as it goes in the words', () => {
  it('is bare where it is one word, and in quotes where it would fall apart', () => {
    expect(tokenFor('$', 'frontend-design')).toBe('$frontend-design')
    expect(tokenFor('$', '$release')).toBe('$release')
    expect(tokenFor('@', 'linear:create_issue')).toBe('@linear:create_issue')
    expect(tokenFor('@', 'Google Drive')).toBe('@"Google Drive"')
    expect(tokenFor('@', '@scope/server')).toBe('@"scope/server"')
    expect(tokenFor('$', 'v1.')).toBe('$"v1."')
  })

  it('is read back as it was written', () => {
    for (const name of ['pdf', 'Google Drive', 'größer', 'a/b', 'v1.', 'x:y_z'])
      for (const marker of ['$', '@'] as const)
        expect(found(`use ${tokenFor(marker, name)}, please`)).toEqual([tokenFor(marker, name)])
  })
})

describe('the names in a text', () => {
  it('stand at a word’s start', () => {
    expect(found('use $frontend-design with @github, not me@home.com or 5$')).toEqual([
      '$frontend-design',
      '@github',
    ])
    expect(found('(see @linear)\n$pdf')).toEqual(['@linear', '$pdf'])
  })

  it('are not files and folders', () => {
    expect(found('read @src/app.ts and $HOME/notes and @docs\\a.md')).toEqual([])
  })

  it('lose the end of the sentence they stand at', () => {
    expect(spellings('@linear.')).toEqual(['@linear.', '@linear'])
    expect(spellings('@linear')).toEqual(['@linear'])
    expect(spellings('@"a b."')).toEqual(['@"a b."'])
  })
})
