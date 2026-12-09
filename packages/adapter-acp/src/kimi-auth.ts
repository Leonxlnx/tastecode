import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DEFAULT_OAUTH_HOST = 'https://auth.kimi.com'
const DEFAULT_BASE_URL = 'https://api.kimi.com/coding/v1'
const PROVIDER = 'managed:kimi-code'

/**
 * The file Kimi CLI's model provider reads its sign-in from. Existence only:
 * the file is the provider's credential and is never read here.
 *
 * Captured from kimi-code 0.29.1 (its bundled `resolveKimiCodeOAuthKey` and
 * `resolveKimiCodeRuntimeAuth`): the provider's token slot follows from its
 * OAuth host and base URL, `credentials/kimi-code.json` only for the default
 * pair (auth.kimi.com with api.kimi.com) and
 * `credentials/kimi-code-env-<16 hex of sha256>.json` for any other, such as
 * the auth.kimi.ai / api.kimi.ai pair a login from outside China writes. The
 * runtime derives the slot again on every turn and ignores a configured key
 * that differs, so this does the same. A probe of `kimi-code.json` alone said
 * "signed in" while every turn ended "Authentication required".
 */
export function kimiCredentialFile(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const kimiHome = env['KIMI_CODE_HOME'] || join(home, '.kimi-code')
  const configured = readProviderEndpoints(join(kimiHome, 'config.toml'))
  const envBaseUrl = env['KIMI_CODE_BASE_URL']
  const envOAuthHost = env['KIMI_CODE_OAUTH_HOST'] ?? env['KIMI_OAUTH_HOST']
  const envOverride = envBaseUrl !== undefined || envOAuthHost !== undefined
  // Kimi trims the host but only strips trailing slashes from the base URL.
  const oauthHost = ((envOverride ? envOAuthHost : configured.oauthHost) ?? DEFAULT_OAUTH_HOST)
    .trim()
    .replace(/\/+$/, '')
  const baseUrl = (
    (envBaseUrl !== undefined ? envBaseUrl : configured.baseUrl) ?? DEFAULT_BASE_URL
  ).replace(/\/+$/, '')
  const name =
    oauthHost === DEFAULT_OAUTH_HOST && baseUrl === DEFAULT_BASE_URL
      ? 'kimi-code'
      : `kimi-code-env-${createHash('sha256')
          .update(JSON.stringify({ oauthHost, baseUrl }))
          .digest('hex')
          .slice(0, 16)}`
  return join(kimiHome, 'credentials', `${name}.json`)
}

/**
 * `base_url` of `[providers."managed:kimi-code"]` and `oauth_host` of its
 * `.oauth` table, as Kimi writes them. Anything unreadable leaves the defaults,
 * which name the same file the probe used before.
 */
/** The endpoints of Kimi's managed provider that decide its token slot. */
type KimiProviderEndpoints = { baseUrl?: string | undefined; oauthHost?: string | undefined }

function readProviderEndpoints(file: string): KimiProviderEndpoints {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return {}
  }
  const found: KimiProviderEndpoints = {}
  let table = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const header = /^\[\s*([^\][]+?)\s*\]$/.exec(line)
    if (header) {
      table = header[1]!.replace(/\s*\.\s*/g, '.').replace(/'/g, '"')
      continue
    }
    const entry = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line)
    if (!entry) continue
    const [, key, value] = entry
    if (table === `providers."${PROVIDER}"` && key === 'base_url') {
      found.baseUrl = tomlString(value!) ?? found.baseUrl
    } else if (table === `providers."${PROVIDER}".oauth` && key === 'oauth_host') {
      found.oauthHost = tomlString(value!) ?? found.oauthHost
    } else if (table === `providers."${PROVIDER}"` && key === 'oauth') {
      // The inline form: oauth = { storage = "file", key = "...", oauth_host = "..." }
      const inline = /(?:^|[{,\s])oauth_host\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/.exec(value!)
      if (inline) found.oauthHost = tomlString(inline[1]!) ?? found.oauthHost
    }
  }
  return found
}

/** A TOML basic ("...") or literal ('...') string at the start of `value`. */
function tomlString(value: string): string | undefined {
  const literal = /^'([^']*)'/.exec(value)
  if (literal) return literal[1]
  const basic = /^"((?:[^"\\]|\\.)*)"/.exec(value)
  if (!basic) return undefined
  try {
    return JSON.parse(`"${basic[1]}"`) as string
  } catch {
    return undefined
  }
}

/**
 * Whether Kimi would use the login in `file`. After a rejected token refresh
 * kimi-code 0.29.1 does not delete the file: it overwrites it with a "revoked"
 * marker whose access token is empty (its `revokedTombstone`), and its own
 * sign-in check (`classifyToken`) treats that, or a file it cannot parse, as
 * no login. An existence check kept saying "signed in" after the first turn
 * had already ended "Authentication required".
 *
 * This is the one place the adapter opens a provider's credential file: it
 * answers only whether the access token is empty, and the value is neither
 * kept, returned nor logged.
 */
export function kimiLoginUsable(file: string): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false
    const access = Reflect.get(parsed, 'access_token')
    return typeof access === 'string' && access.length > 0
  } catch {
    return false
  }
}
