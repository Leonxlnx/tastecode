import type { Account } from '@harness/contracts'
import { killTree, type runCli } from '@harness/proc'
import { CURSOR_COMMAND_TIMEOUT_MS, runCursorAgent, spawnCursorAgent } from './launch.js'
import { readCursorModels } from './listing.js'

/**
 * A read that runs out of time rejects, so the caller keeps the last answer
 * it had instead of hearing that a signed-in account is signed out.
 *
 * The plan comes from `about`, which only adds detail: each command is its
 * own cursor-agent start (3.5–12.8 s on a busy machine), so both start at
 * once, and a failed `about` leaves the row at plain "Signed in".
 */
export async function cursorAccount(run: typeof runCli = runCursorAgent): Promise<Account> {
  const reading = run('cursor-agent', ['status'], CURSOR_COMMAND_TIMEOUT_MS)
  const plan = readCursorPlan(run)
  const status = await reading
  if (status.code !== 0 || !isCursorSignedIn(status.stdout)) return { signedIn: false }
  // `status` calls any stored token pair logged in, even one that expired
  // weeks ago. It only adds that it could not fetch the user, which an
  // offline machine reports as well. `models` checks the expiry locally
  // before it goes online, so in that one ambiguous case it decides: an
  // expired sign-in becomes signed out and the app offers Sign in again,
  // while an offline machine with a valid sign-in stays signed in. The picker
  // asks for the same listing, so a read already under way answers both.
  if (!/unable to fetch user details/i.test(status.stdout)) {
    const email = cursorEmail(status.stdout)
    const name = await plan
    return { signedIn: true, ...(email ? { email } : {}), ...(name ? { plan: name } : {}) }
  }
  // `about` asks for the plan with the same sign-in that just failed to
  // fetch the user, so it has nothing to add here.
  const probe = await readCursorModels(run).catch(() => undefined)
  return { signedIn: !(probe && cursorNeedsSignIn(probe)) }
}

async function readCursorPlan(run: typeof runCli): Promise<string | undefined> {
  try {
    const about = await run(
      'cursor-agent',
      ['about', '--format', 'json'],
      CURSOR_COMMAND_TIMEOUT_MS,
    )
    return about.code === 0 ? cursorPlan(about.stdout) : undefined
  } catch {
    return undefined
  }
}

/** A plan name fit for a row: one short line, no control characters. */
const PLAN_NAME = /^[^\p{Cc}]{1,60}$/u

/**
 * The plan `cursor-agent about --format json` names. In 2026.07.23-e383d2b
 * (`./src/commands/about.ts`, 5814.index.js) `about` asks Cursor's
 * `DashboardService/GetPlanInfo` with the CLI's own sign-in and prints
 * `subscriptionTier`: `planInfo.planName`, the name the CLI's `/usage` screen
 * shows as is, or null when signed out or the request failed. The object is
 * printed two-space indented; a notice printed around it is skipped. Nothing
 * here reads a credential.
 */
export function cursorPlan(output: string): string | undefined {
  const start = output.indexOf('{')
  const end = output.lastIndexOf('}')
  if (start === -1 || end < start) return undefined
  let value: unknown
  try {
    value = JSON.parse(output.slice(start, end + 1))
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null || !('subscriptionTier' in value)) {
    return undefined
  }
  const tier = value.subscriptionTier
  if (typeof tier !== 'string') return undefined
  const name = tier.trim().replace(/\s+/g, ' ')
  return PLAN_NAME.test(name) ? name : undefined
}

export function isCursorSignedIn(output: string): boolean {
  return !/not authenticated|not logged in/i.test(output) && /authenticated|logged in/i.test(output)
}

/**
 * The address `status` prints for a fetched account, "✓ Logged in as
 * <email>" in 2026.07.23-e383d2b (fixtures/cursor-status-2026-10-16.json).
 * The character class leaves out color codes a terminal build might add.
 */
export function cursorEmail(output: string): string | undefined {
  return /logged in as\s+([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i.exec(output)?.[1]
}

export const CURSOR_SIGN_IN_REQUIRED =
  'Your Cursor sign-in has expired or is missing. Sign in to Cursor again.'

/**
 * Whether cursor-agent refused a command because it has no usable sign-in.
 *
 * Before any account command the CLI checks its stored sign-in locally and
 * exits with "Authentication required" when the access token is missing or
 * about to expire. It does not renew a browser sign-in by itself, so once
 * that token runs out every listing and every turn fails until the user signs
 * in again. Captured from 2026.07.23-e383d2b in
 * fixtures/cursor-expired-sign-in-2026-10-14.json.
 */
export function cursorNeedsSignIn(result: {
  code: number | null
  stdout: string
  stderr?: string | undefined
}): boolean {
  return (
    result.code !== 0 && /authentication required/i.test(`${result.stdout}\n${result.stderr ?? ''}`)
  )
}

export type CursorLogin = { loginId: string; cancel: () => Promise<void> }

/**
 * The sign-in page `cursor-agent login` prints, "Open a browser and navigate
 * to this link: https://cursor.com/loginDeepControl?…" in 2026.12.04-3564be9.
 * Only a cursor.com address counts, and only once the line has ended.
 */
export function cursorLoginUrl(output: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
  for (const match of plain.matchAll(/(https:\/\/[^\s'"<>]+)\s/g)) {
    try {
      const url = new URL(match[1]!)
      if (url.hostname === 'cursor.com' || url.hostname.endsWith('.cursor.com')) return url.href
    } catch {
      // Not a link.
    }
  }
  return undefined
}

/** How long the sign-in waits for the printed link before it goes on without one. */
const LOGIN_URL_WAIT_MS = 20_000

/**
 * Starts `cursor-agent login` and answers with its sign-in page, which the
 * app opens itself. The CLI's own opener is turned off (NO_OPEN_BROWSER, its
 * documented switch): from a background process it opened nothing visible
 * on some machines, and the row then waited forever with no page and no
 * link. Without a printed link in time the sign-in still goes on as before.
 */
export async function startCursorLogin(
  onComplete: (result: { loginId: string; success: boolean; error: string | null }) => void,
  options: { urlWaitMs?: number } = {},
): Promise<CursorLogin & { authUrl?: string }> {
  const loginId = crypto.randomUUID()
  const child = spawnCursorAgent('cursor-agent', ['login'], { env: { NO_OPEN_BROWSER: '1' } })
  // An undrained pipe blocks the CLI once it has written a buffer's worth
  // (device codes, verbose retries) and the sign-in would hang forever, so
  // both are always read; stdout is kept until the link shows.
  let printed = ''
  let found: ((url: string | undefined) => void) | undefined
  const link = new Promise<string | undefined>((resolve) => {
    found = resolve
  })
  const wait = setTimeout(() => found?.(undefined), options.urlWaitMs ?? LOGIN_URL_WAIT_MS)
  wait.unref?.()
  child.stdout.on('data', (chunk: Buffer | string) => {
    if (!found) return
    printed = (printed + chunk.toString()).slice(-8192)
    const url = cursorLoginUrl(printed)
    if (url) {
      found(url)
      found = undefined
      printed = ''
    }
  })
  child.stderr.resume()
  let settled = false
  const finish = (success: boolean, error: string | null) => {
    if (settled) return
    settled = true
    clearTimeout(deadline)
    clearTimeout(wait)
    found?.(undefined)
    found = undefined
    void killTree(child).then(
      () => onComplete({ loginId, success, error }),
      () => onComplete({ loginId, success: false, error: 'Cursor sign-in could not stop.' }),
    )
  }
  const deadline = setTimeout(
    () => {
      finish(false, 'Cursor sign-in timed out.')
    },
    10 * 60 * 1000,
  )
  deadline.unref?.()
  child.on('error', () => finish(false, 'Cursor could not start its sign-in flow.'))
  child.on('exit', (code) => finish(code === 0, code === 0 ? null : 'Cursor sign-in failed.'))
  const authUrl = await link
  return { loginId, cancel: () => killTree(child), ...(authUrl ? { authUrl } : {}) }
}

export async function signOutCursor(): Promise<void> {
  const result = await runCursorAgent('cursor-agent', ['logout'])
  if (result.code !== 0) throw new Error('Cursor could not sign out.')
}
