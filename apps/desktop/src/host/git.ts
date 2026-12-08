/**
 * git for the host. It runs in folders the user merely opens, so it's never started by its
 * bare name: on Windows that looks in the folder it runs in before PATH, and a `git.exe`
 * shipped in a repository would run instead. It's found once on PATH (never in a working
 * folder, the way TasteCode's server finds every tool) and started by its full path; when it
 * isn't there, each call fails as a missing git always has, and nothing falls back to the
 * bare name.
 */
import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { locateCommand } from '@harness/proc/cli'

const isWindows = process.platform === 'win32'

export type GitOptions = {
  cwd: string
  timeout: number
  maxBuffer?: number
  env?: NodeJS.ProcessEnv
}

export type GitResult = { stdout: string; stderr: string }

/** The environment git is looked for with. On Windows only a program can be started without
    a shell (a .cmd or .bat git can't), so only those count, as a bare `git` only found them. */
function lookupEnvironment(): NodeJS.ProcessEnv {
  if (!isWindows) return process.env
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env))
    if (key.toUpperCase() !== 'PATHEXT') env[key] = value
  env['PATHEXT'] = '.COM;.EXE'
  return env
}

let found: Promise<string | undefined> | undefined

/** git's full path, looked up once (again only while it isn't found). Undefined: no git. */
export function gitFile(): Promise<string | undefined> {
  found ??= locateCommand('git', lookupEnvironment()).then(
    (file) => {
      // Only a full path: a relative one would be looked up in the working folder again.
      if (file && isAbsolute(file)) return file
      found = undefined
      return undefined
    },
    () => {
      found = undefined
      return undefined
    },
  )
  return found
}

/** Forgets the git found; tests only. */
export function forgetGitForTests(): void {
  found = undefined
}

/** What a missing program fails with, so callers say what they always said without git. */
function missing(): Error {
  return Object.assign(new Error('git isn’t installed (not found on PATH)'), {
    code: 'ENOENT',
    stdout: '',
    stderr: '',
  })
}

/**
 * Runs git by its full path in `cwd`, hidden (an app without a console of its own gets one
 * opened for each command on Windows). Resolves with what it printed; rejects as execFile
 * does, with `stdout`, `stderr` and `code` on the error, when it fails or isn't installed.
 */
export async function runGit(args: readonly string[], options: GitOptions): Promise<GitResult> {
  const git = await gitFile()
  if (!git) throw missing()
  return new Promise((resolve, reject) => {
    execFile(
      git,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeout,
        ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
        ...(options.env ? { env: options.env } : {}),
        encoding: 'utf8',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr })
        // git went (uninstalled, moved): look for it again next time.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') found = undefined
        reject(Object.assign(error, { stdout, stderr }))
      },
    )
  })
}
