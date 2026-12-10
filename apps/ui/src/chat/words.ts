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

export const phaseOf = (items: ChatItem[]) =>
  items.findLast((item) => item.kind === 'user' || item.kind === 'text')?.id ?? ''

export function useThinkingWord(seed: string, phase: string) {
  const [now, setNow] = useState(() => ({ phase, at: Math.floor(Math.random() * WORDS.length) }))
  if (now.phase !== phase) setNow({ phase, at: now.at + 1 })
  const hand = handOf(seed)
  return hand[now.at % hand.length]!
}
