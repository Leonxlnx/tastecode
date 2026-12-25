// @vitest-environment happy-dom
import { contrast, parseColour } from '@harness/themes'
import { expect, it } from 'vitest'
import { styleFiles, tokenRules, tokensNow } from './css-tokens.test-support'

// Hints, times and captions are 12 and 13 px: under 4.5:1 they were hard to read on a card.
const GROUNDS = {
  dark: { page: '#131313', card: '#1c1c1e' },
  light: { page: '#ffffff', sidebar: '#f3f4f6' },
} as const

it.each(['dark', 'light'] as const)('reads every text grey at 4.5:1 or more, %s', (look) => {
  const { shell } = tokensNow(document, look, tokenRules(styleFiles()))
  for (const token of ['--nd-text-2', '--nd-text-3'] as const)
    for (const [name, ground] of Object.entries(GROUNDS[look]))
      expect(
        contrast(parseColour(shell[token]!)!, parseColour(ground)!),
        `${token} on the ${name}`,
      ).toBeGreaterThanOrEqual(4.5)
})
