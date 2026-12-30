import type { ProviderId } from '@harness/contracts'
import { PRODUCT_NAME } from '@harness/contracts'

/**
 * Which providers this build offers.
 *
 * The packaged desktop passes HARNESS_EDITION: `release` for public builds,
 * `dev` for the developer scripts. Every provider's code ships in both; a
 * release build only leaves the others out of the listings and refuses to
 * start them, so promotion between branches never has to delete adapters.
 * The developer edition offers the v1 roster (DEV_V1_PROVIDERS).
 * Unset (pnpm dev, `pnpm harness`, tests) offers every provider.
 */
// Antigravity is left out of public builds: Google's Antigravity FAQ says wrapping agy
// inside third-party apps is not supported under consumer plans (Leon, 2026-11-03).
const RELEASE_PROVIDERS: readonly ProviderId[] = ['claude-code', 'codex', 'grok', 'cursor']

/**
 * The v1 roster of the developer edition (Leon, 2026-12-20): Claude Code, Codex, Grok,
 * Cursor, OpenCode and Antigravity, plus API connections, and since 2026-12-30 the agents
 * through ACP. None of those is listed before somebody adds it. Pi waits until after v1; its
 * code stays, and its old chats stay readable. This is the one switch: set it to `undefined`
 * and the developer edition offers every provider again. The release edition is not affected
 * (RELEASE_PROVIDERS above).
 */
export const DEV_V1_PROVIDERS: readonly ProviderId[] | undefined = [
  'claude-code',
  'codex',
  'grok',
  'cursor',
  'opencode',
  'antigravity',
  'acp',
  'api',
]

let offered: ReadonlySet<ProviderId> | undefined

/**
 * Reads the edition once and removes it from the environment, so agent CLIs
 * and terminals started by this server do not inherit it.
 */
export function takeEdition(env: NodeJS.ProcessEnv): void {
  const edition = env['HARNESS_EDITION']
  delete env['HARNESS_EDITION']
  if (!edition) {
    offered = undefined
    return
  }
  if (edition === 'dev') {
    offered = DEV_V1_PROVIDERS ? new Set(DEV_V1_PROVIDERS) : undefined
    return
  }
  if (edition !== 'release') throw new Error(`Unknown HARNESS_EDITION "${edition}".`)
  offered = new Set(RELEASE_PROVIDERS)
}

export function providerOffered(provider: ProviderId): boolean {
  return !offered || offered.has(provider)
}

export function assertProviderOffered(provider: ProviderId): void {
  if (!providerOffered(provider)) {
    throw new Error(
      `${provider} is not part of this ${PRODUCT_NAME} build. This chat stays readable.`,
    )
  }
}
