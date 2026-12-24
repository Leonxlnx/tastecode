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
  'Sign in to Grok again under Settings › Providers, or run `grok login` in a terminal.'

const GENERIC_RPC_MESSAGES = new Set([
  '',
  'internal error',
  'server error',
  'invalid request',
  'invalid params',
  'unknown error',
])

const MISSING_SESSION_MESSAGE =
  /\b(session|conversation|thread)\b.*\b(not found|missing|does not exist|no longer exists)\b|\bno (saved )?(session|conversation) found\b/i

const NON_MISSING_SESSION_CODES = new Set([
  'FS_PERMISSION_DENIED',
  'FS_DISK_QUOTA_EXCEEDED',
  'AUTH_REQUIRED',
  'UNAUTHORIZED',
])

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function nonEmptyString(value: unknown): string | undefined {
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
 * Grok's own sentence, without the indented diagnostics block. Adds TasteCode's
 * sign-in guidance when Grok asks for a login or when xAI refused and does not
 * expect automatic recovery.
 */
export function formatGrokSignInRefusal(message: string, httpStatus: unknown): string | undefined {
  if (httpStatus !== 401) return undefined
  const paragraphs = message
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
  const service = paragraphs[0]
  if (!service) return undefined
  // Between the first and last paragraphs sits Grok's indented diagnostics block
  // (Model, Auth, Version, Available).
  const last = paragraphs.at(-1)
  const grok = paragraphs.length > 1 && last && !/^Model:/m.test(last) ? last : undefined
  const host = serviceHost(/\bfrom (https?:\/\/\S+?):\s/.exec(service)?.[1])
  const xai = host === 'x.ai' || host.endsWith('.x.ai')
  const signInAgain =
    /Run `grok login`/i.test(message) || (xai && !/will recover automatically/i.test(message))
  return [service, grok, signInAgain ? GROK_SIGN_IN_AGAIN : undefined]
    .filter((part) => part !== undefined)
    .join(' ')
}

/** Safe human-readable text carried on `JsonRpcError.data`, if any. */
export function extractJsonRpcErrorDetail(data: JsonRpcValue | undefined): string | undefined {
  const direct = nonEmptyString(data)
  if (direct) return direct
  const record = asRecord(data)
  if (!record) return undefined
  const nestedError = asRecord(record['error'])
  return (
    nonEmptyString(record['message']) ??
    nonEmptyString(record['error']) ??
    nonEmptyString(nestedError?.['message']) ??
    nonEmptyString(record['detail']) ??
    nonEmptyString(record['details'])
  )
}

function dataErrorCode(data: JsonRpcValue | undefined): string | undefined {
  const record = asRecord(data)
  if (!record) return undefined
  return nonEmptyString(record['code']) ?? nonEmptyString(record['error_code'])
}

function dataHttpStatus(data: JsonRpcValue | undefined): number | undefined {
  const record = asRecord(data)
  if (!record) return undefined
  const status = record['http_status'] ?? record['httpStatus'] ?? record['status']
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

/** ACP's `auth_required` error, or an older agent that only says so in words. */
export function isAuthRequired(cause: unknown): boolean {
  if (cause instanceof JsonRpcError && cause.code === ACP_AUTH_REQUIRED) return true
  return /auth/i.test(cause instanceof Error ? cause.message : String(cause))
}

/**
 * Formats an ACP error for the user. Generic JSON-RPC wrappers such as
 * `"Internal error"` are replaced with the safe detail from `JsonRpcError.data`,
 * and structured Grok 401 refusals get sign-in guidance.
 */
export function formatAcpErrorMessage(cause: unknown, notSignedIn: () => string): string {
  if (cause instanceof JsonRpcError) {
    if (cause.code === ACP_AUTH_REQUIRED) return notSignedIn()
    const detail = extractJsonRpcErrorDetail(cause.data)
    const status = dataHttpStatus(cause.data)
    if (detail && status === 401) {
      const refusal = formatGrokSignInRefusal(detail, status)
      if (refusal) return refusal
    }
    const base = cause.message.trim()
    if (detail && GENERIC_RPC_MESSAGES.has(base.toLowerCase())) {
      return detail
    }
    if (base) return base
    if (detail) return detail
  }
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Whether a `session/load` error indicates that the provider no longer has the
 * saved session (deleted, cleaned up, moved project path, or another machine).
 * Auth, permission, quota, configuration, and missing-workspace errors stay distinct.
 */
export function isMissingAcpSessionError(cause: unknown, workspacePath: string): boolean {
  if (!(cause instanceof JsonRpcError)) return false
  if (cause.code === ACP_AUTH_REQUIRED) return false
  if (dataHttpStatus(cause.data) === 401) return false

  const code = dataErrorCode(cause.data)
  if (code && NON_MISSING_SESSION_CODES.has(code)) return false

  const detail = extractJsonRpcErrorDetail(cause.data) ?? cause.message
  if (/\b(auth|sign in|login|unauthorized|permission denied|forbidden)\b/i.test(detail)) {
    return false
  }

  // Standard ACP "Resource not found" on session/load.
  if (cause.code === ACP_RESOURCE_NOT_FOUND) return true

  // Grok reports a missing persisted session directory as -32603 with
  // FS_NOT_FOUND / "Path not found.". Only classify it as a missing session
  // when the workspace folder itself actually exists on disk.
  if (cause.code === -32603 && (code === 'FS_NOT_FOUND' || /^path not found\.?$/i.test(detail))) {
    return Boolean(workspacePath) && existsSync(workspacePath)
  }

  if (MISSING_SESSION_MESSAGE.test(detail)) {
    return !workspacePath || existsSync(workspacePath)
  }

  return false
}

export type CodedError = Error & { code?: string }

/**
 * Wraps a `session/load` failure with a readable message and, when verified as
 * a missing saved session, `code = 'provider_session_missing'`.
 */
export function toSessionLoadError(
  cause: unknown,
  workspacePath: string,
  notSignedIn: () => string,
): Error {
  const message = formatAcpErrorMessage(cause, notSignedIn)
  const missing = isMissingAcpSessionError(cause, workspacePath)
  if (cause instanceof Error && cause.message === message && !missing) return cause
  const error: CodedError = new Error(message, { cause })
  if (missing) error.code = 'provider_session_missing'
  return error
}
