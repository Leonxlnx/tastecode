/**
 * The words the helpers half of the engine puts in front of you. The rest it shares with the
 * chat half (engine/chat/words.ts).
 */

/** A saved conversation cut to its newest steps. Classic client's words
    (ui/workspace/NativeSubagentTranscript.tsx), with his apostrophe. */
export const omitted = (count: number) =>
  `${count.toLocaleString('en-US')} earlier ${count === 1 ? 'step isn’t' : 'steps aren’t'} shown.`

/** Stop on one helper that did nothing, under its row. The server's words follow. */
export const helperNotStopped = (why: string) => `Not stopped: ${why}`

/** Why, where Stop was taken and it still runs a while later. */
export const STILL_RUNS = 'it still runs.'
