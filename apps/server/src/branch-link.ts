import { githubRepositoryFromRemote } from './pull-requests.js'

const HEADS = 'refs/heads/'

/**
 * Where a branch's commits go when that is not its own name on origin.
 *
 * `gh pr checkout` of a fork's pull request writes the fork's address into the branch's settings
 * (`branch.<name>.remote`, `.pushRemote`, `.merge`) without adding a remote for it, or GitHub's
 * read-only `refs/pull/<n>/head` when its author lets nobody else push (gh 2.83 `checkout.go`,
 * and the settings it left behind).
 */
export type BranchLink = {
  /** An address, not one of the checkout's remotes. */
  address?: string
  /** The GitHub repository that address, or a remote other than origin, points at. */
  repository?: string
  /** The branch over there. */
  branch?: string
  /** It follows this pull request (of `repository`), whose branch it can't push to. */
  pull?: number
}

/** `git config` arguments that read every remote's address and what the branch is set to. */
export const linkSettings = (branch: string): string[] => [
  'config',
  '-z',
  '--get-regexp',
  `^(remote[.].*[.]url|branch[.]${branch.replace(/[.+(){}|$]/g, '[$&]')}[.](remote|pushremote|merge))$`,
]

/** What `git config -z` printed: `key\nvalue\0`. The last of several values counts, as in git. */
export function parseSettings(stdout: string): Map<string, string> {
  const settings = new Map<string, string>()
  for (const entry of stdout.split('\u0000')) {
    const end = entry.indexOf('\n')
    if (end > 0) settings.set(entry.slice(0, end), entry.slice(end + 1))
  }
  return settings
}

export const remoteUrl = (settings: ReadonlyMap<string, string>, name: string) =>
  settings.get(`remote.${name}.url`)

export function linkOf(settings: ReadonlyMap<string, string>, branch: string): BranchLink {
  const own = (key: string) => settings.get(`branch.${branch}.${key}`)
  const remote = own('pushremote') || own('remote')
  const merge = own('merge') ?? ''
  if (!remote) return {}
  const url = remoteUrl(settings, remote)
  const address = url === undefined && /[/\\:]/.test(remote) ? remote : undefined
  const found = githubRepositoryFromRemote(url ?? address ?? '')
  const pull = /^refs\/pull\/(\d+)\/head$/.exec(merge)
  if (pull) return { pull: Number(pull[1]), ...(found ? { repository: found } : {}) }
  const there = merge.startsWith(HEADS) ? merge.slice(HEADS.length) : ''
  if (!there) return {}
  if (address !== undefined)
    return { address, branch: there, ...(found ? { repository: found } : {}) }
  // A branch started from a remote's (`git switch -c fix upstream/main`) follows it and is not
  // it: only one with its name is that remote's own.
  return found && remote !== 'origin' && there === branch
    ? { repository: found, branch: there }
    : {}
}
