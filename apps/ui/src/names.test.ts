import { expect, it } from 'vitest'
import { cleanName, lettersOf, LONGEST_NAME, quoted } from './names'

it('is one line with no space around it', () => {
  expect(cleanName('  Fix \n the\tlogin ')).toBe('Fix the login')
  expect(cleanName('a\u0000b')).toBe('a b')
})

it('is empty when there is nothing to see', () => {
  for (const typed of ['', '   ', '\n', '\u200b', ' \u200d\ufeff '])
    expect(cleanName(typed)).toBe('')
})

it('is cut between letters, an emoji of several parts as a whole', () => {
  const almost = 'x'.repeat(LONGEST_NAME - 1)
  expect(cleanName(`${almost}yz`)).toBe(`${almost}y`)
  // One letter too long for the last place.
  expect(cleanName(`${almost}🎉`)).toBe(almost)
  expect(cleanName(`${almost}👩‍👩‍👧`)).toBe(almost)
  const family = '👩‍👩‍👧'.repeat(40)
  const cut = cleanName(family)
  expect(cut.length).toBeLessThanOrEqual(LONGEST_NAME)
  expect(cut.length % '👩‍👩‍👧'.length).toBe(0)
  // A word is not left with the space before the next one.
  expect(cleanName(`${almost} more`)).toBe(almost)
})

it('counts an emoji of several parts as one letter', () => {
  expect(lettersOf('Für 2')).toEqual(['F', 'ü', 'r', ' ', '2'])
  expect(lettersOf('👩‍👩‍👧 u\u0308')).toEqual(['👩‍👩‍👧', ' ', 'u\u0308'])
  expect(quoted('👩‍👩‍👧'.repeat(41))).toBe(`“${'👩‍👩‍👧'.repeat(39)}…”`)
  expect(quoted('Fix the login')).toBe('“Fix the login”')
})
