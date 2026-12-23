/**
 * What an agent writes while it thinks, as the chat keeps it (mirror.ts): Claude's summary,
 * Codex's, another agent's thoughts. Bounded, since a long chat holds hundreds of them, and
 * told in steps, not per streamed piece: nobody reads it at the speed it streams.
 */

/** The most that is kept of one think; past it, its row says there was more. */
export const THOUGHT_MAX = 20_000
/** How long a think that streams waits before its row is told again. */
export const THOUGHT_MS = 250
/** Where a heading is looked for: near the end, where the newest one is. */
const TAIL = 3000

/** What's kept of a think's text: nothing for one without words. */
export function keptThought(text: string | undefined): { text?: string; cut?: boolean } {
  const words = text?.trim()
  if (!words) return {}
  return words.length > THOUGHT_MAX
    ? { text: words.slice(0, THOUGHT_MAX), cut: true }
    : { text: words }
}

/**
 * What a think is about, by the newest heading of its summary (a line all in bold, as Codex
 * writes them: "**Reading the store**"); '' when it has none, or the line is still arriving.
 */
export function thoughtAbout(text: string): string {
  const tail = text.length > TAIL ? text.slice(text.indexOf('\n', text.length - TAIL) + 1) : text
  let about = ''
  for (const line of tail.split('\n')) {
    const heading = /^\s*\*\*([^*]{3,80})\*\*[.:]?\s*$/.exec(line)?.[1]?.trim()
    if (heading) about = heading.replace(/[.:…]+$/, '')
  }
  return about
}
