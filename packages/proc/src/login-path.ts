import { statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { desktopPath, noteLoginPath } from './desktop-path.js'
import { killTree, spawnOwned } from './kill.js'

/**
 * PATH as the person's own terminal has it, on macOS and Linux.
 *
 * An app opened from Finder or a launcher never ran the person's shell. desktopPath() knows the
 * folders of the usual installers; a folder only `.zprofile` or `.zshrc` names (MacPorts, nix, n,
 * one of their own) it cannot guess, and an agent in it counted as not installed while the app's
 * own Terminal found it. So the shell is asked once, as a login shell, and again after one of the
 * files it starts with changed. Windows keeps PATH in the registry (refreshWindowsPath).
 */

/** Runs a script in a login shell and gives what it printed. */
export type LoginShell = (shell: string, script: string, env: NodeJS.ProcessEnv) => Promise<string>

/** A shell that asks something, or loads much, is not waited for longer. */
const SHELL_LIMIT_MS = 5_000
/** One that took too long is asked again after this, and each further time after twice as long:
    a computer that has just started is slow once, a shell that asks something always is. */
const ASK_AGAIN_MS = 60_000
const OUTPUT_LIMIT = 1_000_000
/** Around the answer: the shell's own files may print a greeting. */
const MARK = '__terminal_path__'
const SCRIPT = `echo ${MARK}; printenv PATH; echo ${MARK}`

/** What decides over PATH as a login shell starts. An installer that adds its folder writes here. */
const STARTUP_FILES = [
  '.zshenv',
  '.zprofile',
  '.zshrc',
  '.zlogin',
  '.bash_profile',
  '.bash_login',
  '.bashrc',
  '.profile',
  '.config/fish/config.fish',
  '.config/fish/conf.d',
  '.config/fish/fish_variables',
]
const SYSTEM_FILES = ['/etc/paths', '/etc/paths.d', '/etc/profile', '/etc/zprofile']

const runLoginShell: LoginShell = (shell, script, env) =>
  new Promise((resolve, reject) => {
    // csh takes -l alone only.
    const flags = shell.endsWith('csh') ? '-ic' : '-ilc'
    const child = spawnOwned(shell, [flags, script], {
      cwd: os.homedir(),
      env: { ...env, TERM: env['TERM'] ?? 'dumb' },
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let output = ''
    const limit = setTimeout(() => {
      void killTree(child).catch(() => undefined)
      reject(new Error('The login shell did not answer in time.'))
    }, SHELL_LIMIT_MS)
    // Something its files left running can hold the pipe open: the second mark is the end.
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (output.length < OUTPUT_LIMIT) output += chunk
      if (answerIn(output) !== undefined) resolve(output)
    })
    child.once('error', reject)
    child.once('exit', () => {
      clearTimeout(limit)
      // What it printed last may still be on its way here.
      setImmediate(() => resolve(output))
    })
  })

function answerIn(output: string): string | undefined {
  const [, answer, after] = output.split(MARK)
  return after === undefined ? undefined : answer?.trim()
}

let read: { stamp: string; done: Promise<boolean>; failed: number; askAgainAt: number } | undefined

/** Make the next refreshLoginPath() ask again. */
export function expireLoginPath(): void {
  read = undefined
}

/**
 * Asks the login shell for its PATH, unless nothing changed since it last answered, and adds what
 * is new to the PATH of this process. Says whether that was a folder. Never throws; a shell that
 * does not answer changes nothing and is asked again a while later.
 */
export function refreshLoginPath(
  options: {
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    home?: string
    run?: LoginShell
  } = {},
): Promise<boolean> {
  if ((options.platform ?? process.platform) === 'win32') return Promise.resolve(false)
  const env = options.env ?? process.env
  const shell = env['SHELL'] || userShell()
  if (!shell || !path.posix.isAbsolute(shell)) return Promise.resolve(false)
  const stamp = startupStamp(shell, options.home ?? env['HOME'] ?? os.homedir(), env)
  const before = read?.stamp === stamp ? read : undefined
  if (before && Date.now() < before.askAgainAt) return before.done
  const done = (options.run ?? runLoginShell)(shell, SCRIPT, env).then(
    (output) => {
      const answer = answerIn(output)
      if (!answer) return false
      const added = noteLoginPath(
        // `.` or a relative folder would mean another place for every program that is started.
        answer.split(path.posix.delimiter).filter((entry) => path.posix.isAbsolute(entry)),
      )
      // Some programs start with this process's environment as it is.
      if (added) env['PATH'] = desktopPath(undefined, { ...options, env })
      return added
    },
    () => {
      asked.failed += 1
      asked.askAgainAt = Date.now() + ASK_AGAIN_MS * 2 ** (asked.failed - 1)
      return false
    },
  )
  const asked = { stamp, done, failed: before?.failed ?? 0, askAgainAt: Infinity }
  read = asked
  return done
}

function userShell(): string | null {
  try {
    return os.userInfo().shell
  } catch {
    return null
  }
}

/** Changes with the shell and with any of the files it starts with. */
function startupStamp(shell: string, home: string, env: NodeJS.ProcessEnv): string {
  const zsh = env['ZDOTDIR'] || home
  const files = [
    ...STARTUP_FILES.map((file) => path.join(file.startsWith('.z') ? zsh : home, file)),
    ...SYSTEM_FILES,
  ]
  const times = files.map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0)
  return [shell, ...times].join('\0')
}
