/**
 * The first start's steps (Onboarding.tsx): whether they are due, which one is up, and that they
 * never come again once finished or skipped. Kept on this computer under one key, which the setup's
 * own window and the main one both read (a change in one reaches the other):
 * the step that is up (so a window closed in the middle comes back at that step), `done`, or
 * `skip` for a profile that already had chats or projects when this version first ran.
 *
 * A profile is judged once, when the window knows both its chats and its projects: none of
 * either, and no sign of an earlier version (its welcome put away, its import offer answered,
 * folders opened in it), is a first start. Everyone else never sees the steps.
 */
import { useSyncExternalStore } from 'react'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export const ONBOARD_KEY = 'yolren.onboard.1'
export const STEPS = ['welcome', 'agents', 'look', 'notify', 'chats'] as const
export type Step = (typeof STEPS)[number]
export type Kept = Step | 'done' | 'skip' | null

const LEGACY_DONE: readonly [string, readonly string[]][] = [
  ['yolren.welcome', ['done']],
  ['yolren.imports.offer.1', ['done', 'skip']],
]

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Steps there were once, and where a profile left at one goes on. */
const GONE_STEPS: Record<string, Kept> = { mode: 'notify', project: 'done' }

function readKept(): Kept {
  const value = read(ONBOARD_KEY)
  if (value !== null && Object.hasOwn(GONE_STEPS, value)) return GONE_STEPS[value]!
  if (value === 'done' || value === 'skip') return value
  return (STEPS as readonly string[]).includes(value ?? '') ? (value as Step) : null
}

function write(value: Exclude<Kept, null>) {
  try {
    localStorage.setItem(ONBOARD_KEY, value)
  } catch {
    // Not kept: judged again on the next start.
  }
}

/** Signs that this profile ran an earlier version: it is not a first start. */
export function usedBefore(): boolean {
  if (LEGACY_DONE.some(([key, values]) => values.includes(read(key) ?? ''))) return true
  try {
    const opened: unknown = JSON.parse(read('yolren.projects') ?? '[]')
    return Array.isArray(opened) && opened.length > 0
  } catch {
    return false
  }
}

/** What a profile not judged yet is, once its chats and projects are known. */
export function judge(chats: number, projects: number, before: boolean): 'welcome' | 'skip' {
  return chats === 0 && projects === 0 && !before ? 'welcome' : 'skip'
}

let kept: Kept = readKept()
let asked = 0
const listeners = new Set<() => void>()

function set(value: Exclude<Kept, null>) {
  kept = value
  write(value)
  for (const listener of listeners) listener()
}

// The setup's own window went on a step, or finished: the main one knows, and the other way round.
if (typeof addEventListener === 'function')
  addEventListener('storage', (e) => {
    if (e.key !== ONBOARD_KEY) return
    kept = readKept()
    for (const listener of listeners) listener()
  })

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useOnboardKept = () => useSyncExternalStore(subscribe, () => kept)
/** Counts the asks to see the steps again (Settings › General), for the page to come up. */
export const useOnboardAsked = () => useSyncExternalStore(subscribe, () => asked)

export const onboardKept = () => kept

/** Judges a profile not judged yet; a judged one stays as it is. */
export function settle(chats: number, projects: number) {
  if (kept !== null) return
  set(judge(chats, projects, usedBefore()))
}

export const goToStep = (step: Step) => set(step)
export const finishOnboard = () => set('done')

/** The step `by` further among those there are, or none past either end. */
export function stepFrom(step: Step, by: 1 | -1, steps: readonly Step[] = STEPS): Step | null {
  return steps[steps.indexOf(step) + by] ?? null
}

/** From Settings › General: the steps again, from the first. */
export function showOnboardAgain() {
  asked += 1
  set('welcome')
}

/** For tests: forget what was read at load and read the storage again. */
export function resetOnboardForTests() {
  kept = readKept()
  asked = 0
  for (const listener of listeners) listener()
}
