import { describe, expect, it } from 'vitest'
import { hasBlockedWord } from './words-clean'

/** The words here are turned by 13 letters, as in the list itself. */
const turned = (text: string) =>
  text.replace(/[a-z]/g, (one) => String.fromCharCode(((one.charCodeAt(0) - 84) % 26) + 97))
const blocked = (text: string) => hasBlockedWord(turned(text))

describe('a word that has no place over the box', () => {
  it('is found as a whole word, with its endings, in English and in German', () => {
    for (const one of ['shpx', 'n shpxvat zrff', 'fuvggl', 'n anxrq jbzna', 'frkl png', 'cbea'])
      expect(blocked(one), one).toBe(true)
    for (const one of ['avttn', 'anmv', 'uherafbua', 'fcnfgv']) expect(blocked(one), one).toBe(true)
    expect(hasBlockedWord(`${turned('fpurv')}\u00dfe`)).toBe(true)
  })

  it('is found where someone tries to hide it', () => {
    const [swear, slur] = [turned('fuvg'), turned('nffubyr')]
    expect(hasBlockedWord(swear.toUpperCase())).toBe(true)
    expect(hasBlockedWord(swear.replace('i', '1'))).toBe(true)
    expect(hasBlockedWord(slur.replace('a', '@').replace('o', '0'))).toBe(true)
    expect(hasBlockedWord([...swear].join(' '))).toBe(true)
    expect(hasBlockedWord(`so ${[...swear].join('.')} now`)).toBe(true)
    expect(hasBlockedWord(swear.replace('i', 'iiii'))).toBe(true)
    expect(hasBlockedWord(swear.replace('i', '\u200bi'))).toBe(true)
    // With a Cyrillic letter in it.
    expect(hasBlockedWord(turned('cbea').replace('o', '\u043e'))).toBe(true)
  })

  it('is not seen in a word that only has its letters', () => {
    const fine = [
      ...['a sleeping pixel cat', 'the days until New Year', 'ship it', 'fix a bug', 'push it'],
      ...['Essex', 'Sussex cockpit', 'Scunthorpe United', 'a Maine Coon', 'spicy ramen', 'Nigeria'],
      ...[
        'snigger',
        'assassin',
        'classic bass',
        'grape juice',
        'analysis',
        'a therapist',
        'peacock',
      ],
      ...['a great cock-a-doodle rooster', 'der Hund ist dick', 'Dick Tracy', 'shiitake', 'japan'],
      ...['1455 $a55 2026-12-26', 'wow!!!', 'yesss', 'so cooool', 'goooal', 'a b c d', '8:08', ''],
    ]
    for (const one of fine) expect(hasBlockedWord(one), one).toBe(false)
  })
})
