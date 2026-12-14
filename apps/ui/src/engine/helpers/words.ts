/**
 * The words the helpers half of the engine puts in front of you. The rest it shares with the
 * chat half (engine/chat/words.ts).
 */

/** A saved conversation cut to its newest steps. Classic client's words
    (ui/workspace/NativeSubagentTranscript.tsx), with his apostrophe. */
export const omitted = (count: number) =>
  `${count.toLocaleString()} earlier ${count === 1 ? 'step isn’t' : 'steps aren’t'} shown.`
