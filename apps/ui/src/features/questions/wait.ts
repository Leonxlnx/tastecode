/**
 * How long a chat's agent waits for an answer to a question before it goes on by itself
 * (`ChatSetup.wait`): the times there are to pick, and how they read.
 */

/** Minutes, close together where a minute matters; null: as long as it takes. */
export const WAITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 30, 45, 60, null] as const
export type Wait = number | null

/** The longest there is to pick before no limit. */
export const MOST = 60

/** Where a time stands on the ruler, counted in marks: on its own, or between two (12 minutes,
    typed in, stand a little before the middle of 10 and 15). */
export function placeOf(wait: Wait): number {
  if (wait === null) return WAITS.length - 1
  const at = WAITS.findIndex((one) => one !== null && one >= wait)
  if (at < 0) return WAITS.indexOf(MOST)
  const [low, high] = [WAITS[at - 1] ?? wait, WAITS[at]!]
  return high === wait || at === 0 ? at : at - (high - wait) / (high - low)
}

/** The minutes in what was typed or pasted, as digits; none yet: ''. */
export const minutesIn = (text: string) => (/\d+/.exec(text)?.[0] ?? '').replace(/^0+/, '')

export const NO_LIMIT = 'No limit'
export const waitName = (wait: Wait) => (wait === null ? NO_LIMIT : `${wait} min`)
const minutes = (wait: number) => `${wait} ${wait === 1 ? 'minute' : 'minutes'}`
/** The same for a screen reader. */
export const waitSaid = (wait: Wait) => (wait === null ? NO_LIMIT : minutes(wait))

/** What a time means, under the ruler that sets it. */
export const MEANS = {
  time: 'With no answer, it decides and carries on',
  none: 'It waits for you, however long it takes',
  typing: `From 1 to ${MOST} minutes`,
} as const

/** Of the ring's round (WaitRing): a clock's hour, so 15 minutes is a quarter; full: no end. */
export const shareOf = (wait: Wait) => (wait === null ? 1 : wait / 60)

/** What is left of a wait, as a clock counts down. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** The line a question nobody answered leaves in the chat. */
export const letGoWords = (letGo: { by: 'wait'; minutes: number } | { by: 'off' }) =>
  letGo.by === 'wait'
    ? `No answer in ${letGo.minutes} min, so the agent went on by itself`
    : 'Questions were turned off, so the agent went on by itself'
