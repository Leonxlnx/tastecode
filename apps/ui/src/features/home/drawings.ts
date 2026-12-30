/**
 * The drawings agents made to stand over New chat's box, and the ones being made: kept on this
 * computer, like the face that shows them (face.ts).
 */
import { useSyncExternalStore } from 'react'
import type { FaceId } from './face'
import type { Who } from './who'
import { hasBlockedWord } from './words-clean'

export interface Drawing {
  id: string
  /** What was asked for: "I want ...". */
  wish: string
  /** Empty until there is one. */
  svg: string
  /** What it was before it was last changed. */
  was?: string
  /** The quiet chat it is made in, which goes on when it is to be changed. */
  chat: string
  /** Which model is at it, or was last. None for one from before this was kept. */
  by?: Who | undefined
  state: 'drawing' | 'done' | 'failed'
  /** What is being changed about it now. */
  change?: string
  /** How many pictures went with what was asked last. They themselves are not kept. */
  pictures?: number
  /** How often its agent was told that it can't be shown. */
  tries?: number
  /** Why it failed, for the person. */
  problem?: string
  /** The turn of its chat that was read last: one that ends after it has the next answer. */
  seen?: string
  /** What stood there before it: stands there again where nothing came of it. */
  before?: { face: FaceId; drawing: string }
}

const KEY = 'yolren.home.drawings'
export const MOST_DRAWINGS = 12

function read(): readonly Drawing[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter(isDrawing).slice(-MOST_DRAWINGS) : []
  } catch {
    return []
  }
}

function isDrawing(one: unknown): one is Drawing {
  const had = one as Partial<Drawing> | null
  return (
    typeof had?.id === 'string' &&
    typeof had.wish === 'string' &&
    typeof had.svg === 'string' &&
    typeof had.chat === 'string' &&
    ['drawing', 'done', 'failed'].includes(had.state ?? '') &&
    !hasBlockedWord(had.wish)
  )
}

let current: readonly Drawing[] | null = null
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

export const drawings = () => (current ??= read())
export const drawingOf = (id: string) => drawings().find((one) => one.id === id)

export const useDrawings = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, drawings)

function keep(next: readonly Drawing[]) {
  current = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Kept for this session only.
  }
  tell()
}

/** Keeps one more; what had to make room for it is given back. */
export function addDrawing(drawing: Drawing): Drawing | undefined {
  const rest = drawings()
  // The oldest makes room, never one that is being made.
  const over =
    rest.length >= MOST_DRAWINGS ? rest.find((one) => one.state !== 'drawing') : undefined
  keep([...rest.filter((one) => one !== over), drawing])
  return over
}

export function changeDrawing(id: string, change: Partial<Drawing>) {
  keep(drawings().map((one) => (one.id === id ? { ...one, ...change } : one)))
}

export function dropDrawing(id: string) {
  keep(drawings().filter((one) => one.id !== id))
}

/** A short name from what was asked for: "a sleeping pixel cat" is Sleeping pixel cat. */
export function nameOf(wish: string) {
  const own = wish.trim().replace(/^(an?|the|some|my)\s+/i, '') || wish.trim()
  return own.charAt(0).toUpperCase() + own.slice(1)
}

// Another window of the app changed them.
if (typeof addEventListener === 'function')
  addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    current = null
    tell()
  })
