import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runGit } from '@harness/proc/git'
import type { ResultOf } from '@harness/contracts'
import { z } from 'zod'

/**
 * Compare the running checkout against its own branch on GitHub (`main` where GitHub doesn't have
 * that one). A checkout with work of its own on top of the newest commit is up to date.
 *
 * Lives server-side because the renderer's CSP deliberately talks to one
 * local server and nothing else. Both halves are allowed to be unknowable —
 * a packaged build has no git history, and offline is a normal state, not an
 * exception — so the result names what it could not learn instead of
 * throwing.
 */

const REPO = 'Leonxlnx/tastecode'
const GitHubCommitSchema = z.object({
  sha: z.string().optional(),
  commit: z
    .object({
      message: z.string().optional(),
      committer: z.object({ date: z.string().optional() }).optional(),
    })
    .optional(),
})

// Git runs in the app's own checkout, not in the server's working folder: the probe must
// describe that checkout, and `origin` must not come from whatever repository the server
// happened to start in.
const OWN_CHECKOUT = { cwd: dirname(fileURLToPath(import.meta.url)), timeoutMs: 10_000 }

type Probe = {
  head(): Promise<string | undefined>
  /** Whether a commit is part of what runs here; one this checkout doesn't have is not. */
  contains?(sha: string): Promise<boolean>
  fetchLatest(): Promise<{ sha: string; message: string; date: string } | { error: string }>
}

const REAL_PROBE: Probe = {
  head: () =>
    runGit(['rev-parse', 'HEAD'], OWN_CHECKOUT).then(
      ({ stdout }) => stdout.trim() || undefined,
      () => undefined,
    ),
  contains: (sha) =>
    runGit(['merge-base', '--is-ancestor', sha, 'HEAD'], OWN_CHECKOUT).then(
      () => true,
      () => false,
    ),
  fetchLatest: async () => {
    const branch = await ownBranch()
    const response = await fetch(`https://api.github.com/repos/${REPO}/commits/${branch}`, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8_000),
    }).catch(() => undefined)
    if (response?.ok) {
      const parsed = GitHubCommitSchema.safeParse(await response.json())
      const sha = parsed.success ? parsed.data.sha : undefined
      if (parsed.success && sha) {
        const data = parsed.data
        return {
          sha,
          message: (data.commit?.message ?? '').split('\n')[0] ?? '',
          date: data.commit?.committer?.date ?? '',
        }
      }
    }
    // The repo is private (404 for anonymous callers) or GitHub is down.
    // git ls-remote uses the user's own credentials and answers with the sha
    // alone — less detail, but a correct verdict beats a rich error.
    return lsRemoteHead(branch)
  },
}

/** The branches GitHub has builds of; a branch of one's own is compared with `main`. */
const SHARED = ['main', 'nightly', 'dev']

async function ownBranch(): Promise<string> {
  const name = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], OWN_CHECKOUT).then(
    ({ stdout }) => stdout.trim(),
    () => '',
  )
  return SHARED.includes(name) ? name : 'main'
}

async function lsRemoteHead(
  branch: string,
): Promise<{ sha: string; message: string; date: string } | { error: string }> {
  const sha = await runGit(['ls-remote', 'origin', `refs/heads/${branch}`], OWN_CHECKOUT).then(
    ({ stdout }) => stdout.split(/\s/)[0],
    () => undefined,
  )
  return sha ? { sha, message: '', date: '' } : { error: 'Could not reach GitHub.' }
}

export async function checkForUpdates(
  probe: Probe = REAL_PROBE,
): Promise<ResultOf<'system.updateCheck'>> {
  const localCommit = await probe.head()
  let latest: Awaited<ReturnType<Probe['fetchLatest']>>
  try {
    latest = await probe.fetchLatest()
  } catch {
    latest = { error: 'Could not reach GitHub.' }
  }

  if ('error' in latest) {
    return {
      ...(localCommit ? { localCommit } : {}),
      error: latest.error,
    }
  }
  const upToDate =
    localCommit !== undefined &&
    (localCommit === latest.sha || (await probe.contains?.(latest.sha).catch(() => false)) === true)
  return {
    ...(localCommit ? { localCommit } : {}),
    remote: latest,
    ...(localCommit ? { upToDate } : {}),
  }
}
