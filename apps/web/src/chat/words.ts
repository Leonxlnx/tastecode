/**
 * What a chat says while the agent thinks and has nothing more exact to report: not just
 * "Thinking" (the user's ask, after Claude Code's own), a word that stays until the agent
 * says something new (`phase`: your message, then each stretch of its own writing), rolled
 * in letter by letter where it's shown (SwapText). It used to change every few seconds, and
 * then with every moment of thinking (before each command in a long run), which the user
 * found restless ("only change when it's on a different phrase"). Each chat is dealt its own
 * shuffled hand, so two working side by side don't say the same thing.
 */
import { useState } from 'react'
import type { ChatItem } from '@yolren/contracts'

const WORDS = [
  'Thinking',
  'Pondering',
  'Mulling it over',
  'Noodling',
  'Puzzling',
  'Musing',
  'Brewing',
  'Percolating',
  'Simmering',
  'Tinkering',
  'Untangling',
  'Scheming',
  'Conjuring',
  'Wrangling',
  'Cogitating',
  'Ruminating',
  'Chewing on it',
  'Sketching it out',
  'Connecting dots',
  'Marinating',
]

/** A chat's own order for the words, kept while the app is open. */
const hands = new Map<string, string[]>()
function handOf(seed: string) {
  let hand = hands.get(seed)
  if (!hand) {
    hand = [...WORDS]
    for (let i = hand.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[hand[i], hand[j]] = [hand[j]!, hand[i]!]
    }
    hands.set(seed, hand)
  }
  return hand
}

/** Where a chat's words are: your newest message or what the agent wrote after it. Its
    steps and thinking in between don't move it on. */
export const phaseOf = (items: ChatItem[]) =>
  items.findLast((item) => item.kind === 'user' || item.kind === 'text')?.id ?? ''

/** The word to show now for `seed` (a chat's id): the next one whenever `phase` changes. */
export function useThinkingWord(seed: string, phase: string) {
  const [now, setNow] = useState(() => ({ phase, at: Math.floor(Math.random() * WORDS.length) }))
  if (now.phase !== phase) setNow({ phase, at: now.at + 1 })
  const hand = handOf(seed)
  return hand[now.at % hand.length]!
}
