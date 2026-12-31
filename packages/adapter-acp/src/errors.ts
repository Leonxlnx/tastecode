import { existsSync } from 'node:fs'
import { JsonRpcError, type JsonRpcValue } from '@harness/proc'

/** ACP's `auth_required` error code. */
export const ACP_AUTH_REQUIRED = -32000

/** ACP's `resource_not_found` error code (missing session on `session/load`). */
export const ACP_RESOURCE_NOT_FOUND = -32002

/** JSON-RPC standard error codes for server-initiated requests we cannot satisfy. */
export const JSONRPC_METHOD_NOT_FOUND = -32601
export const JSONRPC_INVALID_PARAMS = -32602

export const GROK_SIGN_IN_AGAIN =
  'Sign in to Grok again under Settings › Accounts, or run `grok login` in a terminal.'

const GENERIC_RPC_MESSAGES = new Set([
  '',
  'internal error',
  'server error',
  'invalid request',
  'invalid params',
  'unknown error',
])

/** How much of what an agent wrote to stderr is kept to say why it ended. */
export const EXIT_STDERR_CHARS = 8192
const EXITED = / exited \(code (-?\d+)\)$/
const NODE_VERSION = /^Node\.js v\d/
const STACK_FRAME = /^at .+[:)]/
/** What a Rust program says under every panic. */
const BACKTRACE_HINT = /^note: .*RUST_BACKTRACE=/
const NOT_THE_REASON = [STACK_FRAME, NODE_VERSION, BACKTRACE_HINT]
/** Colours, which a line shown in the window must not carry. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g

/**
 * An agent that ends by itself wrote why to stderr, where only the log had it: "Kiro exited
 * (code 101)" goes on with its last line that says something. `starting`: it never got to a
 * session, which the server words as an agent that couldn't start. `secrets` never leave.
 */
export function explainExit(
  error: Error,
  stderr: string,
  { starting, secrets = [] }: { starting: boolean; secrets?: readonly string[] },
): void {
  const code = EXITED.exec(error.message)?.[1]
  if (code === undefined) return
  let said: string | undefined
  for (const raw of stderr.split(/\r?\n/)) {
    const line = raw.replace(ANSI, '').trim()
    if (/\p{L}{2}/u.test(line) && !NOT_THE_REASON.some((one) => one.test(line))) said = line
  }
  // A short one ("1", "true") is a setting, and its letters stand in ordinary words.
  for (const secret of secrets.flatMap((value) => [value, value.replace(/^Bearer /i, '')]))
    if (secret.length >= 8) said = said?.replaceAll(secret, '•••')
  if (said) error.message += `: ${said.length > 300 ? `${said.slice(0, 299).trimEnd()}…` : said}`
  if (starting)
    Object.assign(error, {
      startExitCode: Number(code),
      ...(said ? { startExitDetail: said } : {}),
    })
}

const MISSING_SESSION_MESSAGE =
  /\b(session|conversation|thread)\b.*\b(not found|missing|does not exist|no longer exists)\b|\bno (saved )?(session|conversation) found\b/i

const NON_MISSING_SESSION_CODES = new Set([
  'FS_PERMISSION_DENIED',
  'FS_DISK_QUOTA_EXCEEDED',
  'AUTH_REQUIRED',
  'UNAUTHORIZED',
])

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function serviceHost(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/**
 * Formats a Grok 401 sign-in refusal into the refusing service's line and
 * Grok's own sentence, stripping the indented diagnostics block and adding
 * sign-in guidance when Grok asks for login or xAI refuses without auto-recovery.
 */
export function formatGrokSignInRefusal(message: string, httpStatus: unknown): string | undefined {
  if (httpStatus !== 401) return undefined
  const paragraphs = message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  const service = paragraphs[0]
  if (!service) return undefined
  // Between the first and last paragraphs sits Grok's indented diagnostics block (Model, Auth, Version, Available).
  const last = paragraphs.at(-1)
  const grok = paragraphs.length > 1 && last && !/^Model:/m.test(last) ? last : undefined
  const host = serviceHost(/\bfrom (https?:\/\/\S+?):\s/.exec(service)?.[1])
  const xai = host === 'x.ai' || host.endsWith('.x.ai')
  const signInAgain =
    /Run `grok login`/i.test(message) || (xai && !/will recover automatically/i.test(message))
  return [service, grok, signInAgain ? GROK_SIGN_IN_AGAIN : undefined].filter(Boolean).join(' ')
}

/** Safe human-readable text carried on `JsonRpcError.data`, if any. */
export function extractJsonRpcErrorDetail(data: JsonRpcValue | undefined): string | undefined {
  const record = asRecord(data)
  if (!record) return nonEmptyString(data)
  return (
    nonEmptyString(record['message']) ??
    nonEmptyString(record['error']) ??
    nonEmptyString(asRecord(record['error'])?.['message']) ??
    nonEmptyString(record['detail']) ??
    nonEmptyString(record['details'])
  )
}

function dataHttpStatus(data: JsonRpcValue | undefined): number | undefined {
  const record = asRecord(data)
  const status = record?.['http_status'] ?? record?.['httpStatus'] ?? record?.['status']
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

/** ACP's `auth_required` error, or an older agent that only says so in words. */
export function isAuthRequired(cause: unknown): boolean {
  if (cause instanceof JsonRpcError && cause.code === ACP_AUTH_REQUIRED) return true
  // An agent that ended while it started answered nothing. Its last words, which `explainExit`
  // added, can name an "author" or a folder called "auth", and are shown as they are.
  if (cause instanceof Error && 'startExitCode' in cause) return false
  return /auth/i.test(cause instanceof Error ? cause.message : String(cause))
}

/**
 * Formats an ACP error for the user: replaces generic JSON-RPC wrappers with
 * safe `JsonRpcError.data` detail and formats structured Grok 401 refusals.
 */
export function formatAcpErrorMessage(cause: unknown, notSignedIn: () => string): string {
  if (cause instanceof JsonRpcError) {
    if (cause.code === ACP_AUTH_REQUIRED) return notSignedIn()
    const detail = extractJsonRpcErrorDetail(cause.data)
    const refusal = detail ? formatGrokSignInRefusal(detail, dataHttpStatus(cause.data)) : undefined
    if (refusal) return refusal
    const base = cause.message.trim()
    if (!GENERIC_RPC_MESSAGES.has(base.toLowerCase())) return base
    return detail ?? `The agent reported “${base || 'unknown error'}” and gave no reason.`
  }
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Whether a `session/load` error indicates that the saved session is gone.
 * Auth, permission, quota, config, and missing-workspace errors stay distinct.
 */
export function isMissingAcpSessionError(cause: unknown, workspacePath: string): boolean {
  if (!(cause instanceof JsonRpcError) || cause.code === ACP_AUTH_REQUIRED) return false
  if (dataHttpStatus(cause.data) === 401) return false

  const record = asRecord(cause.data)
  const code = nonEmptyString(record?.['code']) ?? nonEmptyString(record?.['error_code'])
  if (code && NON_MISSING_SESSION_CODES.has(code)) return false

  const detail = extractJsonRpcErrorDetail(cause.data) ?? cause.message
  if (/\b(auth|sign in|login|unauthorized|permission denied|forbidden)\b/i.test(detail)) {
    return false
  }
  if (cause.code === ACP_RESOURCE_NOT_FOUND) return true
  // Grok reports a missing persisted session dir as -32603 FS_NOT_FOUND / "Path not found.";
  // only treat it as a missing session when the workspace itself exists on disk.
  if (cause.code === -32603 && (code === 'FS_NOT_FOUND' || /^path not found\.?$/i.test(detail))) {
    return Boolean(workspacePath) && existsSync(workspacePath)
  }
  return MISSING_SESSION_MESSAGE.test(detail) && (!workspacePath || existsSync(workspacePath))
}

export type CodedError = Error & { code?: string }

const SESSION_MISSING = 'provider_session_missing'

/** The saved session cannot be opened, so the server carries the chat to a new one. */
export function missingSession(message: string): Error {
  return Object.assign(new Error(message), { code: SESSION_MISSING })
}

export function toAcpError(cause: unknown, notSignedIn: () => string, code?: string): Error {
  const message = formatAcpErrorMessage(cause, notSignedIn)
  if (cause instanceof Error && cause.message === message && !code) return cause
  const error: CodedError = new Error(message, { cause })
  if (code) error.code = code
  return error
}

/** Wraps a `session/load` failure with a readable message and optional `provider_session_missing` code. */
export function toSessionLoadError(
  cause: unknown,
  workspacePath: string,
  notSignedIn: () => string,
): Error {
  return toAcpError(
    cause,
    notSignedIn,
    isMissingAcpSessionError(cause, workspacePath) ? SESSION_MISSING : undefined,
  )
}
