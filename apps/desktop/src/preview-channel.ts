import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnCli } from '@harness/proc/cli'
import type { BuildEdition } from './owned-server-env.js'

/**
 * The private repository whose releases are the team's internal builds. Only a
 * developer-edition build ever reads it; a release build never learns it exists.
 */
export const previewRepository = 'Leonxlnx/tastecode-preview'

/** Where a developer build looks first, and how it proves it may look there. */
export type PreviewFeed = {
  repository: string
  /** The person's GitHub token for this one check, or undefined. Never stored. */
  token: () => Promise<string | undefined>
}

type SpawnTokenCli = (command: string, args: string[]) => ChildProcessWithoutNullStreams

// On a busy computer starting gh alone can take several seconds, and nobody waits for it.
const TOKEN_TIMEOUT = 20_000
// gh prints one token: gho_/ghp_/ghu_ followed by base62, or github_pat_ with underscores.
const TOKEN_SHAPE = /^[A-Za-z0-9_]{20,255}$/
const MAX_OUTPUT = 4_096

/**
 * The token of the person's own GitHub CLI login, or undefined whenever gh is
 * missing, signed out, slow or prints anything unexpected. Its output and
 * errors are never logged; the token is handed back and nowhere else.
 */
export function readGhToken(
  spawn: SpawnTokenCli = spawnCli,
  timeout = TOKEN_TIMEOUT,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn('gh', ['auth', 'token', '--hostname', 'github.com'])
    } catch {
      resolve(undefined)
      return
    }
    let output = ''
    let done = false
    const finish = (token: string | undefined) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (token === undefined) child.kill()
      resolve(token)
    }
    const timer = setTimeout(() => finish(undefined), timeout)
    timer.unref?.()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      output += chunk
      if (output.length > MAX_OUTPUT) finish(undefined)
    })
    // Read and drop: a full stderr pipe would stall gh until the timeout.
    child.stderr.resume()
    child.on('error', () => finish(undefined))
    child.on('close', (code) => {
      const token = output.trim()
      finish(code === 0 && TOKEN_SHAPE.test(token) ? token : undefined)
    })
    child.stdin.end()
  })
}

/**
 * The preview feed a build follows, if any. Only the developer edition has
 * one; for every other build gh is never asked and the public feed is all
 * there is.
 */
export function previewFeedFor(
  edition: BuildEdition | undefined,
  readToken: () => Promise<string | undefined> = readGhToken,
): PreviewFeed | undefined {
  if (edition !== 'dev') return undefined
  return { repository: previewRepository, token: readToken }
}
