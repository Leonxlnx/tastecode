/**
 * New chat's own words, together: they are the owner's to change. And how wide a title is, so its
 * size can be chosen before it is drawn (layout.ts, fitTitle).
 */
import type { Letters, TitleWidths } from './layout'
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

/** What a chat that waits can be told right on its band. */
export const ANSWER_WORDS = {
  deny: 'Deny',
  allow: 'Allow',
  /** What it asks is not all there: it is read in the chat. */
  open: 'Open',
} as const

/** What the field a chat is renamed in says of its keys. */
export const RENAME_HINT = 'Enter to save, Esc to cancel'

/** What a chat that waits asks for, before the command, the file or the plan itself. */
export const ASK_WORDS = {
  approval: 'Asks for',
  plan: 'Has a plan:',
} as const

export type StartId = 'folder' | 'clone' | 'import' | 'project'
export interface Start {
  id: StartId
  title: string
  line: string
}

/** The ways to begin, with no chat yet, the first three that work here. */
export const STARTS: readonly Start[] = [
  { id: 'folder', title: 'Open a folder', line: 'A project on this computer' },
  { id: 'clone', title: 'Clone a repository', line: 'From GitHub or any link' },
  { id: 'import', title: 'Import your chats', line: 'From the agents you already use' },
  { id: 'project', title: 'New project', line: 'An empty folder with a name' },
]

/** The titles' weight, as in styles/features/home.css. */
export const TITLE_WEIGHT = 560

export interface Measured extends TitleWidths {
  /** How far its first letter's ink stands in from its left edge: large letters are moved out by
      it, so that they stand on one edge with the small line under them and the chat box. */
  side: number
}

let ink: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, Measured>()

/** How wide a title is in `family`, kept for the next time. */
export function measureTitle(title: string, family: string): Measured {
  const key = `${family}|${title}`
  const was = widths.get(key)
  if (was) return was
  if (ink === undefined) ink = document.createElement('canvas').getContext('2d')
  if (ink) ink.font = `${TITLE_WEIGHT} 100px ${family}`
  const across = (text: string): Letters => ({
    // No canvas (a test): a letter is about half as wide as it is high.
    width: ink ? ink.measureText(text).width / 100 : text.length * 0.5,
    letters: text.length,
  })
  // The first letter's ink begins to the right of the point it is drawn at: a negative reach.
  const reach = ink?.measureText([...title][0] ?? '').actualBoundingBoxLeft ?? 0
  const pieces = title.split(/(?<=-)|(?<=\s)(?=\S)/)
  const space = across(' ').width
  const measured = {
    ...across(title),
    words: pieces.map((piece) => across(piece.trimEnd())),
    spaces: pieces.map((piece) => (/\s$/.test(piece) ? space : 0)),
    side: Math.min(0.1, Math.max(0, -reach / 100)),
  }
  if (widths.size > 200) widths.clear()
  widths.set(key, measured)
  return measured
}

/** Measured again once the titles' font is there. */
export const forgetWidths = () => widths.clear()

/** Has the titles' font ready before they are drawn in it. Resolves without it after a moment. */
export function titleFont(family: string): Promise<unknown> {
  const { fonts } = document
  if (!fonts?.load) return Promise.resolve()
  return Promise.race([
    fonts.load(`${TITLE_WEIGHT} 72px ${family}`).catch(() => []),
    new Promise((done) => setTimeout(done, 600)),
  ])
}
