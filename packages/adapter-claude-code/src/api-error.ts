/**
 * Claude Code reports a request the Anthropic API refused as `API Error: <status> <body>`,
 * the body being the API's raw JSON (`{"type":"error","error":{"type":...,"message":...}}`).
 * The chat shows a sentence in its place: what happened and, where waiting helps, to try
 * again later. The raw text goes to the log. Any other text is returned as it came.
 */
const API_ERROR = /^API Error: (\d{3})\b\s*([\s\S]*)$/u

export function readableApiError(text: string): string {
  const match = API_ERROR.exec(text.trim())
  if (!match) return text
  const status = Number(match[1])
  if (status === 429) return "Claude's rate limit was reached. Try again in a few minutes."
  if (status === 529) return 'Claude is overloaded right now. Try again in a few minutes.'
  if (status >= 500)
    return `Claude's servers had a problem (error ${status}). Try again in a few minutes.`
  // A refused request (version too old, prompt too long, sign-in expired): waiting does not
  // help, and the API's own message says what does.
  const said = apiMessage(match[2] ?? '')
  return said
    ? `Claude refused the request: ${said}`
    : `Claude refused the request (error ${status}).`
}

/** The API's own message in an error body: its JSON's `error.message`, or plain text. */
function apiMessage(body: string): string | undefined {
  const trimmed = body.trim()
  if (!trimmed) return undefined
  if (!trimmed.startsWith('{')) return trimmed
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const error = field(parsed, 'error')
    const message = field(error, 'message') ?? field(parsed, 'message')
    return typeof message === 'string' && message.trim() ? message.trim() : undefined
  } catch {
    return undefined
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined
}
