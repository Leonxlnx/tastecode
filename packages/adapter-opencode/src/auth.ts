import type { Account } from '@harness/contracts'
import { runCli } from '@harness/proc/cli'
import { z } from 'zod'

/**
 * OpenCode has no account of its own: it is ready once it can reach at least
 * one model provider. `opencode auth list` names those providers without
 * printing a secret, and this never opens the auth.json it lists.
 *
 * Captured from 1.18.13 on Windows through pipes (fixtures/): a "Credentials"
 * section that ends with "N credentials", then, when provider keys are set in
 * the environment, an "Environment" section that ends with "N environment
 * variable(s)". Piped output uses the ASCII glyphs `T`, `|`, `•` and `—`; a
 * terminal draws `┌`, `│`, `●` and `└`. The counts read the same either way.
 */

/**
 * `opencode auth list` starts the whole CLI: 1.9 to 6.0 s on a quiet machine,
 * 16 s with the CPU at 100%. A check that runs out reports nothing.
 */
export const OPENCODE_AUTH_TIMEOUT_MS = 60_000

type RunCli = (
  command: string,
  args: string[],
  timeoutMs?: number,
) => Promise<{ code: number | null; stdout: string; stderr?: string | undefined }>

export type OpenCodeConnections = { credentials: number; environment: number }

// oxlint-disable-next-line no-control-regex -- terminal colour codes are stripped on purpose
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g

/**
 * `opencode auth list --format json`, captured from 2.4.1: one entry per
 * integration, each listing the connections it holds. 1.x does not know the
 * flag and prints its help instead, so the text reader below still runs there.
 */
const AUTH_JSON_ENTRY = z.object({
  connections: z.array(z.object({ type: z.string() })).optional(),
})

/** The listing's counts from 2.4's JSON, or undefined when it is not that shape. */
export function parseOpenCodeAuthJson(output: string): OpenCodeConnections | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return undefined
  }
  const entries = z.array(AUTH_JSON_ENTRY).safeParse(parsed)
  if (!entries.success) return undefined
  let credentials = 0
  let environment = 0
  for (const entry of entries.data) {
    for (const connection of entry.connections ?? []) {
      // `environment` is a provider key set in the environment, not a stored one.
      if (connection.type === 'environment') environment += 1
      else credentials += 1
    }
  }
  return { credentials, environment }
}

/** The listing's counts, or undefined when it does not look like the captured format. */
export function parseOpenCodeAuthList(output: string): OpenCodeConnections | undefined {
  let credentials: number | undefined
  let environment = 0
  for (const line of output.replace(ANSI, '').split(/\r?\n/)) {
    const credentialCount = /(\d+)\s+credentials?\s*$/i.exec(line)
    if (credentialCount) credentials = Number(credentialCount[1])
    const environmentCount = /(\d+)\s+environment variables?\s*$/i.exec(line)
    if (environmentCount) environment = Number(environmentCount[1])
  }
  return credentials === undefined ? undefined : { credentials, environment }
}

/** A bare `provider/model` line as `opencode models` prints it. */
const MODEL_ID_LINE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:/@-]*$/i

/** Model ids printed by `opencode models`, ignoring headers, help text, and file paths. */
export function parseOpenCodeModelsList(output: string): string[] {
  const models: string[] = []
  for (const raw of output.replace(ANSI, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (MODEL_ID_LINE.test(line)) models.push(line)
  }
  return models
}

/**
 * Signed in when at least one model provider is connected — by a stored
 * credential, a provider key in the environment, or a ready model reported by
 * `opencode models` (such as OpenCode's free tier or a local provider in
 * `opencode.json`). A listing that cannot be read rejects, so the last
 * confirmed answer can stand.
 */
export async function openCodeAccount(run: RunCli = runCli): Promise<Account> {
  // 2.4 lists integrations as JSON; 1.x answers that flag with its help text,
  // whose exit code is 0 and whose output is no JSON, so the plain listing runs.
  const formatted = await run(
    'opencode',
    ['auth', 'list', '--format', 'json'],
    OPENCODE_AUTH_TIMEOUT_MS,
  )
  const fromJson = formatted.code === 0 ? parseOpenCodeAuthJson(formatted.stdout) : undefined
  let connections: OpenCodeConnections | undefined = fromJson
  if (!connections) {
    const result = await run('opencode', ['auth', 'list'], OPENCODE_AUTH_TIMEOUT_MS)
    if (result.code !== 0) {
      throw new Error(`opencode auth list exited with code ${result.code ?? 'unknown'}`)
    }
    connections = parseOpenCodeAuthList(result.stdout)
    if (!connections) throw new Error('opencode auth list printed no credential count')
  }
  if (connections.credentials + connections.environment > 0) return { signedIn: true }

  // No stored credential or env key: OpenCode can still run free `opencode/*`
  // models or local/self-hosted providers configured in `opencode.json`.
  const models = await run('opencode', ['models'], OPENCODE_AUTH_TIMEOUT_MS)
  if (models.code !== 0) {
    throw new Error(`opencode models exited with code ${models.code ?? 'unknown'}`)
  }
  return { signedIn: parseOpenCodeModelsList(models.stdout).length > 0 }
}
