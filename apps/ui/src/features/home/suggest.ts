/**
 * Has your agent think of phrases for the dots and the braces: it is asked in a quiet chat, by the
 * model chosen there (who.ts), and what it answers is added to the ones that are there, each to be
 * changed or removed like any other. The chat is deleted as soon as it was read.
 */
import { useSyncExternalStore } from 'react'
import { deleteChat, stopChat } from '../../chat/store'
import { face, LONGEST_PHRASE, MOST_PHRASES, phrasesOf, setFace } from './face'
import { ask, EVERY_MS, heardIn } from './quiet'
import { whoIsAsked, whoOf, type Who } from './who'
import { hasBlockedWord } from './words-clean'

const MOST_AT_ONCE = 5
/** All an agent answers that would rather not. */
const NO = 'NO PHRASES'

export const askForPhrases = (many: number, had: readonly string[], about: string) =>
  `Think of ${many === 1 ? 'one short phrase' : `${many} short phrases`} for this app\u2019s New chat page${about ? `, about ${about}` : ''}. They stand there one after the other, in large letters over the chat box.

Answer with one \`\`\`text block and nothing else: one phrase to a line, with no numbers, bullets or quotation marks. Use no tools, no files and no web: the app takes the phrases out of your answer.

- Two to five words each, and never more than ${LONGEST_PHRASE} characters with the spaces. No commas and no period.
- In small letters, but for names. In the language of ${about ? 'what they are about' : 'the ones that are there'}.
- Each says something of its own that is good to read at the start of a piece of work: calm, precise and a little playful. No slogans.
- These are there already, so none like them: ${had.map((one) => `"${one}"`).join(', ')}.
- They stand on somebody\u2019s screen all day: nothing sexual, no gore, no slurs or swearing, nothing hateful and nobody made fun of. If that is what is wanted, answer only ${NO}.`

/** "Ship it!" and "ship it" say the same. */
const core = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim() || text

const LISTED = /^\s*(?:[-*\u2022\u2013]|\d+[.)])\s+/

/** The phrases in an answer that can stand there, without the ones that do already. */
export function phrasesFrom(answer: string, had: readonly string[]): string[] {
  const fenced = [...answer.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].at(-1)?.[1]
  const lines = (fenced ?? answer).split('\n')
  // Without a block of its own a list is what was meant, and not what is said around it.
  const listed = fenced === undefined ? lines.filter((one) => LISTED.test(one)) : []
  const there = new Set(had.map(core))
  const found: string[] = []
  for (const line of listed.length ? listed : lines) {
    const phrase = line
      .replace(LISTED, '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s"'`*_\u201c\u201e\u2018\u00ab]+|[\s"'`*_\u201d\u201c\u2019\u00bb]+$/g, '')
      .replace(/(?<!\.)\.$/, '')
    // A comma would take it apart as soon as somebody writes in it (Says.tsx).
    if (!phrase || phrase.length > LONGEST_PHRASE || /,|:$/.test(phrase)) continue
    if (there.has(core(phrase)) || hasBlockedWord(phrase)) continue
    there.add(core(phrase))
    found.push(phrase)
  }
  return found
}

/** "about space." as it goes on after "about". */
export const aboutOf = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^about\s+/i, '')
    .replace(/[.\s]+$/, '')

export interface Suggesting {
  state: 'asking' | 'failed'
  by: Who | undefined
  /** Why nothing came of it. */
  problem?: string
}

let now: Suggesting | null = null
const listeners = new Set<() => void>()
function set(next: Suggesting | null) {
  now = next
  for (const listener of listeners) listener()
}

export const useSuggesting = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => now,
  )

/** The chat that is being waited for, so one a reload cut off is not left behind. */
const KEY = 'yolren.home.suggest'
const keepChat = (chat: string | null) => {
  try {
    if (chat) sessionStorage.setItem(KEY, chat)
    else sessionStorage.removeItem(KEY)
  } catch {
    // Then one that is cut off stays where nobody sees it.
  }
}
export function tidySuggesting() {
  if (now?.state === 'asking') return
  let left: string | null = null
  try {
    left = sessionStorage.getItem(KEY)
  } catch {
    // None was kept.
  }
  if (!left) return
  keepChat(null)
  deleteChat(left)
}

let timer = 0
let asked = ''
function over(next: Suggesting | null) {
  clearInterval(timer)
  timer = 0
  keepChat(null)
  deleteChat(asked)
  set(next)
}

/** Asks for as many as there is room for; `onAdded` hears where the first of them stands. */
export function suggest(about: string, onAdded: (nth: number) => void) {
  if (timer || hasBlockedWord(about)) return
  const had = phrasesOf(face().words)
  const room = MOST_PHRASES - had.length
  if (room < 1) return
  const by = whoOf(whoIsAsked())
  asked = ask(by, null, askForPhrases(Math.min(room, MOST_AT_ONCE), had, about))
  keepChat(asked)
  set({ state: 'asking', by })
  const failed = (problem: string) => over({ state: 'failed', by, problem })
  timer = window.setInterval(() => {
    const heard = heardIn(asked, undefined)
    if (!heard) return
    if ('missing' in heard) return failed('Its chat is gone.')
    if ('problem' in heard) return failed(heard.problem)
    // What was written or removed meanwhile counts.
    const there = phrasesOf(face().words)
    const found = phrasesFrom(heard.text, there).slice(0, MOST_AT_ONCE)
    if (!found.length)
      return failed(
        new RegExp(`\\b${NO}\\b`).test(heard.text)
          ? 'Your agent would rather not write about that.'
          : 'Nothing that fits came back.',
      )
    const words = [...there, ...found].slice(0, MOST_PHRASES)
    if (words.length === there.length) return failed('The list is full by now.')
    setFace({ words })
    over(null)
    onAdded(there.length)
  }, EVERY_MS)
}

export function stopSuggesting() {
  if (!timer) return
  stopChat(asked)
  over(null)
}

/** Whoever goes on has read why nothing came of it. */
export const readSuggesting = () => {
  if (now?.state === 'failed') set(null)
}
