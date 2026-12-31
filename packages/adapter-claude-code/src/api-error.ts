/**
 * Claude Code reports a request the Anthropic API refused as `API Error: <status> <body>`,
 * the body being the API's raw JSON (`{"type":"error","error":{"type":...,"message":...}}`),
 * sometimes with a hint of the CLI's after it (`... · Please run /login`). The chat shows a
 * sentence in its place: what happened and, where waiting helps, to try again later. The raw
 * text goes to the log. Any other text is returned as it came.
 */
const API_ERROR = /^(?:Failed to authenticate\.\s*)?API Error: (\d{3})\b\s*([\s\S]*)$/u

/**
 * A run refused because an external ANTHROPIC_API_KEY env var was rejected: signing in through
 * OAuth will not override it, so the user needs to fix the key in their environment.
 */
const EXTERNAL_API_KEY = /\bFix external API key\b/u
export const EXTERNAL_API_KEY_TEXT =
  'Claude Code could not authenticate with its external API key. Check ANTHROPIC_API_KEY.'

/**
 * A run refused because the account is signed out or its sign-in ran out: the CLI says
 * "Invalid API key · Please run /login", or a 401 (optionally prefixed with
 * "Failed to authenticate.") or structured `authentication_failed`.
 */
const SIGNED_OUT = /(?:^|\s)\/login\b|^(?:Failed to authenticate\.\s*)?API Error: 401\b/u
export const SIGNED_OUT_TEXT = 'Claude Code is signed out. Sign in again in Settings › Accounts.'

/** Whether an error text says an external API key (not a subscription sign-in) was refused. */
export function externalApiKeyError(text: string): boolean {
  return EXTERNAL_API_KEY.test(text.trim().split('\n', 1)[0]!.trim())
}

/** Whether an error says the account is signed out (`SIGNED_OUT` or `authentication_failed`). */
export function signedOutError(text: string, errorKind?: string): boolean {
  const firstLine = text.trim().split('\n', 1)[0]!.trim()
  if (EXTERNAL_API_KEY.test(firstLine)) return false
  return errorKind === 'authentication_failed' || SIGNED_OUT.test(firstLine)
}

export function readableApiError(text: string, errorKind?: string): string {
  if (externalApiKeyError(text)) return EXTERNAL_API_KEY_TEXT
  if (signedOutError(text, errorKind)) return SIGNED_OUT_TEXT
  const match = API_ERROR.exec(text.trim())
  if (!match) return text
  const status = Number(match[1])
  const said = apiMessage(match[2] ?? '')
  // A rate limit has more than one cause (requests or tokens a minute, extra usage a long
  // context needs): the API's own words say which.
  if (status === 429)
    return said
      ? `Claude's rate limit was reached: ${ended(said)} Try again in a few minutes.`
      : "Claude's rate limit was reached. Try again in a few minutes."
  if (status === 529) return 'Claude is overloaded right now. Try again in a few minutes.'
  if (status >= 500)
    return `Claude's servers had a problem (error ${status}). Try again in a few minutes.`
  // A refused request (version too old, prompt too long, sign-in expired): waiting does not
  // help, and the API's own message says what does.
  return said
    ? `Claude refused the request: ${said}`
    : `Claude refused the request (error ${status}).`
}

/**
 * The API's own message in an error body: its JSON's `error.message` with any hint the CLI
 * put after the JSON, or the body when it is plain text. Only the first line counts: held
 * error texts are joined one per line.
 */
function apiMessage(body: string): string | undefined {
  const line = body.trim().split('\n', 1)[0]!.trim()
  if (!line) return undefined
  if (!line.startsWith('{')) return ended(line)
  const end = line.lastIndexOf('}')
  try {
    const parsed: unknown = JSON.parse(line.slice(0, end + 1))
    const error = field(parsed, 'error')
    const message = field(error, 'message') ?? field(parsed, 'message')
    const hint = line
      .slice(end + 1)
      .replace(/^[\s·:–-]+/u, '')
      .trim()
    const words = [typeof message === 'string' ? message.trim() : '', hint].filter(Boolean)
    return words.length > 0 ? words.map(ended).join(' ') : undefined
  } catch {
    return undefined
  }
}

/** Words that end as a sentence does. */
const ended = (words: string) => (/[.!?]$/u.test(words) ? words : `${words}.`)

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined
}
