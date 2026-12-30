/**
 * What stands over New chat's box, as the person set it there (FaceEditor.tsx): one of a few
 * faces, in letters whose width, weight, size and colour are theirs. Kept on this computer, for every
 * window.
 */
import { useSyncExternalStore } from 'react'
import { FACE_COLOURS, FIRST_HUES, huesIn, type FaceColour, type Hues } from './colours'
import { hasBlockedWord } from './words-clean'

export const FACES = [
  { id: 'clock', label: 'Clock' },
  { id: 'dots', label: 'Dots' },
  { id: 'braces', label: 'Braces' },
  { id: 'none', label: 'None' },
] as const
/** `drawn`: one an agent drew (drawings.ts), which `Face.drawing` names. */
export type FaceId = (typeof FACES)[number]['id'] | 'drawn'

export interface Face {
  face: FaceId
  /** The letters' width in percent and their weight, as the font has them. */
  width: number
  weight: number
  /** 0 to 100 of the way from the smallest to the largest. */
  size: number
  colour: FaceColour
  /** The person's own colour, kept while another one is worn. */
  hues: Hues
  /** Its letters run out towards the box. */
  fade: boolean
  /** What the dots and the braces say, one after the other; empty: PHRASES. */
  words: readonly string[]
  /** The clock's day over it, and its hours; null: as the computer has them. */
  day: boolean
  hours24: boolean | null
  /** The drawing that stands there while the face is `drawn`. */
  drawing: string
}

export const WIDTHS = { min: 75, max: 125 } as const
export const WEIGHTS = { min: 200, max: 900 } as const

export const DEFAULT_FACE: Face = {
  face: 'clock',
  width: 125,
  weight: 480,
  size: 60,
  colour: 'ink',
  hues: FIRST_HUES,
  fade: true,
  words: [],
  day: true,
  hours24: null,
  drawing: '',
}

export const PHRASES = ['ship it', 'fix a bug', 'try an idea', 'clean it up', 'start fresh']
export const MOST_PHRASES = 8
export const LONGEST_PHRASE = 32

/** As they were written, without the empty ones and what has no place there. Until 2026-12-26 they were one text with commas. */
function phrasesIn(kept: unknown): readonly string[] {
  const all = typeof kept === 'string' ? kept.split(/[,\n]/) : Array.isArray(kept) ? kept : []
  return all
    .flatMap((one) => (typeof one === 'string' ? [one.trim().slice(0, LONGEST_PHRASE).trim()] : []))
    .filter((one) => one && !hasBlockedWord(one))
    .slice(0, MOST_PHRASES)
}

export const phrasesOf = (words: readonly string[]): readonly string[] =>
  words.length ? words : PHRASES

/** As one text with commas between, and as `words` again; undefined when one of them has no place there. */
export const phrasesText = (words: readonly string[]) => phrasesOf(words).join(', ')
export function wordsIn(text: string): readonly string[] | undefined {
  const all = text.split(/[,\n]/).flatMap((one) => one.trim() || [])
  if (phrasesIn(all).join() !== all.join()) return undefined
  return all.join() === PHRASES.join() ? [] : all
}

const KEY = 'yolren.home.face'

const within = (value: unknown, { min, max }: { min: number; max: number }, or: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.min(max, Math.max(min, value)))
    : or
const oneOf = <T extends string>(value: unknown, all: readonly { id: T }[], or: T) =>
  all.find((one) => one.id === value)?.id ?? or

/** Whatever was kept, as a face there is. */
export function normalizeFace(input: unknown): Face {
  const kept = (input && typeof input === 'object' ? input : {}) as Partial<
    Record<keyof Face, unknown>
  >
  const drawing = typeof kept.drawing === 'string' ? kept.drawing : ''
  return {
    face: kept.face === 'drawn' && drawing ? 'drawn' : oneOf(kept.face, FACES, 'clock'),
    width: within(kept.width, WIDTHS, DEFAULT_FACE.width),
    weight: within(kept.weight, WEIGHTS, DEFAULT_FACE.weight),
    size: within(kept.size, { min: 0, max: 100 }, DEFAULT_FACE.size),
    colour: oneOf(kept.colour, FACE_COLOURS, DEFAULT_FACE.colour),
    hues: huesIn(kept.hues),
    fade: typeof kept.fade === 'boolean' ? kept.fade : DEFAULT_FACE.fade,
    words: phrasesIn(kept.words),
    day: typeof kept.day === 'boolean' ? kept.day : DEFAULT_FACE.day,
    hours24: typeof kept.hours24 === 'boolean' ? kept.hours24 : null,
    drawing,
  }
}

const same = (a: Face[keyof Face], b: Face[keyof Face]) =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((one, i) => one === b[i])
    : a === b

export const sameFace = (a: Face, b: Face) =>
  (Object.keys(DEFAULT_FACE) as (keyof Face)[]).every((key) => same(a[key], b[key]))

/** What Reset puts back: how a face looks and what it says, not which one it is. */
export const { face: _face, drawing: _drawing, ...DEFAULT_LOOK } = DEFAULT_FACE

function read(): Face {
  try {
    return normalizeFace(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return DEFAULT_FACE
  }
}

let current: Face | null = null
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

export const face = (): Face => (current ??= read())

export const useFace = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, face)

/** Changes part of the face and keeps it. */
export function setFace(patch: Partial<Face>) {
  const next = normalizeFace({ ...face(), ...patch })
  if (sameFace(next, face())) return
  current = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Kept for this session only.
  }
  tell()
}

// Another window of the app changed it.
if (typeof addEventListener === 'function')
  addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    current = null
    tell()
  })
