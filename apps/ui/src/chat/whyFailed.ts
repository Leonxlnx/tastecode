/**
 * Why a turn failed, in plain words with what to do about it (the line under the turn, items.tsx).
 * Agents pass on what their service or the network said ("stream disconnected before completion",
 * "529 overloaded_error"), which tells few people anything. What is known here is said first and
 * the agent's own words stay under it; anything else shows as it came. Read from the words alone,
 * so it is the same for every agent.
 */

export type WhyFailed = {
  /** What happened, a sentence. */
  said: string
  /** What to do about it, a sentence: only for the newest turn, where it can still be done. */
  next?: string
  /** The agent's own words, where `said` is not them. */
  own?: string
}

/** Text that says what to do already (the server writes some of these itself), and what is about
    one of its tool servers: neither the model nor the connection is at fault there. */
const SAID = /\bSettings\b|sign in again|try again|\bMCP\b/i

const AGAIN = 'Try again in a moment.'

const KNOWN: readonly [words: RegExp, said: string, next: string][] = [
  [
    /prompt is too long|(?:input|context|conversation) (?:is )?too long|maximum context|context[ _](?:window|length)|too many (?:input )?tokens/i,
    'This chat has become too long for the model.',
    'Carry on in a new chat.',
  ],
  [
    /overloaded|at capacity|high demand|service unavailable|(?:status|error|code|http)\D{0,12}(?:503|529)\b|^\s*(?:503|529)\b/i,
    'The model is very busy right now.',
    AGAIN,
  ],
  [
    /rate.?limit|too many requests|(?:status|error|code|http)\D{0,12}429\b|^\s*429\b/i,
    'Too many requests in a short time.',
    'Wait a minute, then try again.',
  ],
  [
    /\bmodel\b.{0,80}\b(?:not found|not supported|not available|does(?: not|n['’]t) exist|unavailable)\b|unknown model|model_not_found/i,
    'This model can’t be used here.',
    'Pick another model, then try again.',
  ],
  [
    /\bE(?:CONN\w+|NOTFOUND|AI_AGAIN|TIMEDOUT|PIPE)\b|fetch failed|network (?:error|socket)|socket hang up|premature close|\bNGHTTP2_|\[(?:unavailable|deadline_exceeded)\]|error sending request|(?:stream|connection|request)\b.{0,24}\b(?:disconnected|closed|reset|refused|lost|dropped|aborted|timed out)\b/i,
    'The connection was lost.',
    'Check your internet, then try again.',
  ],
  [
    /internal server error|bad gateway|gateway time-?out|api_error|(?:status|error|code|http)\D{0,12}50[024]\b|^\s*50[024]\b/i,
    'The model’s service had a problem.',
    AGAIN,
  ],
  [
    /\bexited (?:with|unexpectedly)|\bexit code\b|process (?:exited|closed|ended|crashed)|\bSIG(?:KILL|TERM|SEGV|ABRT)\b/i,
    'The agent stopped unexpectedly.',
    AGAIN,
  ],
]

export function whyFailed(error: string | undefined): WhyFailed {
  const own = error?.trim()
  if (!own) return { said: 'Something went wrong, and the answer stopped here.' }
  if (SAID.test(own)) return { said: own }
  const known = KNOWN.find(([words]) => words.test(own))
  return known ? { said: known[1], next: known[2], own } : { said: own }
}
