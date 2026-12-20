/**
 * The environment for every git command the server runs: its own environment, `extra`, and
 * `safe.bareRepository=explicit`.
 *
 * Git treats a folder that holds `HEAD`, `objects/` and `refs/` as a bare repository and
 * obeys the `config` beside them, where `core.fsmonitor`, a clean filter or a hook path runs
 * a command. An agent that may write project files without asking can plant those files in a
 * project folder that is not a repository, and the server runs git there at every turn start
 * (checkpoints): a command would run with no approval. With `explicit`, git opens a bare
 * repository only when --git-dir or GIT_DIR names it, which the server never does. Checkouts,
 * linked worktrees and submodules are found through `.git` and are not affected.
 *
 * Set through GIT_CONFIG_COUNT rather than `-c` so it also holds for the git commands git
 * itself starts. Git before 2.31 ignores GIT_CONFIG_COUNT and git before 2.38 the key.
 */
export function gitEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  const count = Number(env['GIT_CONFIG_COUNT'] ?? 0)
  // Git refuses to run at all with a malformed count, so there is nothing to add to.
  if (!Number.isSafeInteger(count) || count < 0) return env
  env[`GIT_CONFIG_KEY_${count}`] = 'safe.bareRepository'
  env[`GIT_CONFIG_VALUE_${count}`] = 'explicit'
  env['GIT_CONFIG_COUNT'] = String(count + 1)
  return env
}
