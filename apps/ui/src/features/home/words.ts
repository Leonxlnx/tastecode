/**
 * New chat's own words, together: they are the owner's to change. And how wide a title is, so its
 * size can be chosen before it is drawn (layout.ts, fitTitle).
 */
import type { Reason } from './order'

export const HOME_WORDS = {
  /** The page's heading, for a screen reader: the page itself has none. */
  title: 'New chat',
  list: 'Your chats',
  starts: 'Start here',
  untitled: 'New chat',
} as const

/** What a chat's state is called; the sidebar says the same. */
export const REASON_WORDS: Record<Reason, string> = {
  waiting: 'Needs you',
  failed: 'Failed',
  news: 'New',
  running: 'Running',
  latest: '',
}

export type StartId = 'folder' | 'clone' | 'project'

/** The three ways to begin, with no chat yet. */
export const STARTS: readonly { id: StartId; title: string; line: string }[] = [
  { id: 'folder', title: 'Open a folder', line: 'One you already have' },
  { id: 'clone', title: 'Clone a repository', line: 'From GitHub or any link' },
  { id: 'project', title: 'New project', line: 'An empty folder with a name' },
]

/** The titles' weight and tracking, as in styles/features/home.css. */
export const TITLE_WEIGHT = 500
export const TITLE_TRACKING = -0.032

export interface Measured {
  /** The title's width at a size of 1. */
  width: number
  /** Its longest word's; a hyphen ends one, as it does where a line breaks. */
  word: number
}

let ink: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, Measured>()

/** How wide a title is in `family` at a size of 1, kept for the next time. */
export function measureTitle(title: string, family: string): Measured {
  const key = `${family}|${title}`
  const was = widths.get(key)
  if (was) return was
  if (ink === undefined) ink = document.createElement('canvas').getContext('2d')
  const across = (text: string) => {
    // No canvas (a test): a letter is about half as wide as it is high.
    if (!ink) return text.length * 0.5
    ink.font = `${TITLE_WEIGHT} 100px ${family}`
    return Math.max(0, ink.measureText(text).width / 100 + text.length * TITLE_TRACKING)
  }
  const measured = {
    width: across(title),
    word: Math.max(0, ...title.split(/\s+|(?<=-)/).map(across)),
  }
  if (widths.size > 200) widths.clear()
  widths.set(key, measured)
  return measured
}

/** Measured again once the interface's font is there. */
export const forgetWidths = () => widths.clear()
