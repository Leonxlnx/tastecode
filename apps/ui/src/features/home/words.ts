/**
 * New chat's own words, together: they are the owner's to change. And how wide a title is, so its
 * size can be chosen before it is drawn (layout.ts, fitTitle).
 */
import { linesIn, type Letters, type TitleFit, type TitleWidths } from './layout'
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
  /** The same, where there is room to say it. */
  chat: 'Open chat',
} as const

/** What the field a chat is renamed in says of its keys. */
export const RENAME_HINT = 'Enter to save, Esc to cancel'

/** What a chat that waits asks for, before the command, the file or the plan itself. */
export const ASK_WORDS = {
  approval: 'Asks for',
  /** All of it is one command: a question that can be answered right there. */
  run: 'Run',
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

/** How wide letters are without tracking, and how many a browser spaces: all in px of `ink`'s font.
    They are measured with some, because that is how they are drawn: only without any are the three
    letters of "ffl" joined into one narrower sign. An emoji of several signs counts as one letter. */
function lettersOf(ink: CanvasRenderingContext2D, text: string): Letters {
  ink.letterSpacing = '1px'
  const one = ink.measureText(text).width
  ink.letterSpacing = '2px'
  const letters = ink.measureText(text).width - one
  ink.letterSpacing = '0px'
  return { width: one - letters, letters }
}

/** How wide a title is in `family`, kept for the next time. */
export function measureTitle(title: string, family: string): Measured {
  const key = `${family}|${title}`
  const was = widths.get(key)
  if (was) return was
  if (ink === undefined) ink = document.createElement('canvas').getContext('2d')
  if (ink) ink.font = `${TITLE_WEIGHT} 100px ${family}`
  const across = (text: string): Letters => {
    // No canvas (a test): a letter is about half as wide as it is high.
    if (!ink) return { width: text.length * 0.5, letters: text.length }
    const { width, letters } = lettersOf(ink, text)
    return { width: width / 100, letters }
  }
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

/** The letters some small print is set in. */
export interface Face {
  family: string
  /** In px. */
  size: number
  weight?: number
}
/** The small print's tracking in em, as in styles/features/home.css. */
const TRACKING = -0.008

const lines = new Map<string, number>()

/** How wide a line of small print is in px, kept for the next time. */
export function widthOf(text: string, { family, size, weight = 400 }: Face): number {
  const key = `${weight} ${size}px ${family}|${text}`
  const was = lines.get(key)
  if (was !== undefined) return was
  if (ink === undefined) ink = document.createElement('canvas').getContext('2d')
  if (ink) ink.font = `${weight} ${size}px ${family}`
  // No canvas (a test): as for a title.
  const wide = ink
    ? lettersOf(ink, text)
    : { width: text.length * 0.5 * size, letters: text.length }
  const width = wide.width + wide.letters * TRACKING * size
  if (lines.size > 600) lines.clear()
  lines.set(key, width)
  return width
}

/** A word longer than this is cut inside: left out, it would leave half of the line empty. */
const LONG = 24

/**
 * As much of `text` as `fits`, in whole words, with dots where the rest was. The browser would put
 * them inside a word as soon as they do not fit behind it. All of the text comes back when not one
 * word of it fits, or the next one is very long: then the browser cuts it.
 */
export function wholeWords(text: string, fits: (shown: string) => boolean): string {
  if (fits(text)) return text
  // Each word's end, and that of each part of a word with hyphens.
  const ends = [...text.matchAll(/\S-(?=\S)|\S(?=\s)/gu)].map((one) => one.index + one[0].length)
  const upTo = (count: number) => `${text.slice(0, ends[count - 1]).replace(/[\s.,;:–—-]+$/u, '')}…`
  let kept = 0
  let above = ends.length + 1
  while (above - kept > 1) {
    const middle = (kept + above) >> 1
    if (fits(upTo(middle))) kept = middle
    else above = middle
  }
  const next = (ends[kept] ?? text.length) - (kept ? ends[kept - 1]! : 0)
  return kept && next <= LONG ? upTo(kept) : text
}

/** What is shown of a line of small print in `width`. */
export const cutTo = (text: string, width: number, face: Face) =>
  wholeWords(text, (shown) => widthOf(shown, face) <= width)

/** What is shown of a title that is too long for its lines (layout.ts, fitTitle). */
export const titleCut = (
  title: string,
  { size, lines: most }: TitleFit,
  column: number,
  family: string,
) => wholeWords(title, (shown) => linesIn(measureTitle(shown, family), size, column) <= most)

/** Measured again once the titles' font is there. */
export const forgetWidths = () => {
  widths.clear()
  lines.clear()
}

/**
 * Calls `listener` when a font of `family` has come, with everything to be measured again. It may
 * come long after the titles were drawn without it (`titleFont`), on a computer with much to do; and
 * the letters of another script are a file of their own, which is only fetched for the first title
 * that has one.
 */
export function onTitleFont(family: string, listener: () => void): () => void {
  const { fonts } = document
  if (!fonts?.addEventListener) return () => {}
  const came = ({ fontfaces }: FontFaceSetLoadEvent) => {
    if (!fontfaces.some((face) => family.includes(face.family.replace(/["']/g, '')))) return
    forgetWidths()
    listener()
  }
  fonts.addEventListener('loadingdone', came)
  return () => fonts.removeEventListener('loadingdone', came)
}

/** Has the titles' font ready before they are drawn in it. Resolves without it after a moment. */
export function titleFont(family: string): Promise<unknown> {
  const { fonts } = document
  if (!fonts?.load) return Promise.resolve()
  return Promise.race([
    // However late it is: nothing stays measured without it, also with the page gone by then.
    fonts.load(`${TITLE_WEIGHT} 72px ${family}`).then(forgetWidths, () => {}),
    new Promise((done) => setTimeout(done, 600)),
  ])
}
