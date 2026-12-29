import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { locateCommand } from './cli.js'
import { applyDesktopPath, applyTerminalLocale } from './desktop-path.js'
import {
  refuseRepositoryElsewhere,
  repositoryOverrides,
  RepositoryElsewhere,
  type SubmoduleScan,
} from './git-config.js'
import { killTree, leaveRunning, spawnOwned } from './kill.js'
import { nativeOnly, programFolders } from './locate.js'
import { patience, type Patience } from './patience.js'

/**
 * The one place the app starts git (git-callers.test.ts fails when another appears).
 *
 * The app's git runs in folders the user merely opened, before any approval and outside
 * every sandbox, so nothing such a folder holds may decide what runs:
 *
 * - git itself is found on PATH outside that folder and started by its full path (locate.ts).
 * - A folder that arrives with its `.git` (an archive, a copied or synced folder) brings its
 *   own hooks and config, and git starts the programs they name. Every command here runs
 *   without the hooks and with those settings put back to the user's own (git-config.ts).
 * - Where that `.git` leads to another computer, git is not started: the folder has none.
 *
 * `userAction` is for the commands a user asks for by name (commit, push, switch a branch):
 * those run as in their terminal, with the repository's hooks, filters and ssh command.
 */
export type GitOptions = {
  cwd: string
  /** The user asked for exactly this command: the repository's hooks and settings apply. */
  userAction?: boolean
  /** On top of the app's own environment; undefined removes a variable. */
  env?: Readonly<Record<string, string | undefined>>
  /** The whole process tree is stopped at this limit (20 seconds unless told). */
  timeoutMs?: number
  /**
   * It is also stopped once it has printed nothing for this long (a push reports its progress).
   * Without a `timeoutMs` beside it there is no other limit: for a command nobody can say the
   * length of (a clone with `--progress`).
   */
  quietMs?: number
  /** Aborted, the whole process tree is stopped too (a clone's index-pack and remote helper). */
  signal?: AbortSignal
  /** The most of stdout that is kept, in bytes; more than that fails the command. */
  maxBuffer?: number
  input?: string | Uint8Array
  /**
   * Stop the command when the app exits. Without it git finishes by itself, so quitting never
   * leaves a checkout half written.
   */
  stopAtExit?: boolean
  /**
   * `configured`: a status or diff shows submodules as the repository's settings say, as in a
   * terminal; without it only another commit counts as a change of one. A list: the submodule
   * paths the caller already read from the index `git add` works on.
   */
  submodules?: 'configured' | readonly string[]
  /**
   * Another checkout of the repository that the command starts git in. Its branch and git folder
   * are its own, and a config can include other files for each (`includeIf`).
   */
  checkout?: string
}

export type GitOutput<T = string> = { stdout: T; stderr: string }

const TIMEOUT_MS = 20_000
/**
 * Now and then (one start in several thousand on Windows) git never gets to its first line: it
 * uses no processor and ends only when it is stopped. A read that has printed nothing for this
 * long is started a second time, and the first of the two to end is the answer. Neither is
 * stopped for being slow: on a busy computer that would cost more starts than it saves. The
 * second has the whole limit, so a repository that is only slow loses nothing by it.
 */
export const AGAIN_MS = 5_000
/** How long the read that wasn't needed may go on by itself before it is stopped. */
export const NOT_NEEDED_MS = 10_000
/** Windows' code for a program it had no room to start (STATUS_DLL_INIT_FAILED). */
const NEVER_RAN = 0xc0000142
const STDOUT_LIMIT = 64 * 1024 * 1024
/** The end of stderr holds git's reason; the thousands of warnings before it are dropped. */
const STDERR_KEPT = 1024 * 1024
const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null'

/** Why a git command failed: its exit code, or `ENOENT` when there is no git to start. */
export class GitError extends Error {
  readonly stdout: string
  constructor(
    message: string,
    readonly code: number | string | null,
    readonly stderr = '',
    stdout: Buffer | string = '',
    readonly timedOut = false,
  ) {
    super(message)
    this.name = 'GitError'
    this.stdout = String(stdout)
  }
}

/** git's full path, or undefined when it is not installed. Never one inside `cwd`. */
export async function gitFile(cwd?: string): Promise<string | undefined> {
  // A .cmd or .bat git cannot be started without a shell.
  const file = await locateCommand('git', nativeOnly(process.env), cwd).catch(() => undefined)
  return file && path.isAbsolute(file) ? file : undefined
}

/**
 * Settings that outrank every config file. A bare repository opens only when it is named: a
 * folder with `HEAD`, `objects/` and `refs/` written into it is otherwise taken for one, and
 * the `config` beside them obeyed. Git before 2.38 ignores that key.
 */
const ALWAYS: ReadonlyArray<readonly [string, string]> = [
  ['safe.bareRepository', 'explicit'],
  ['core.fsmonitor', 'false'],
]
const NO_HOOKS = ['core.hooksPath', NULL_DEVICE] as const

/**
 * `entries` as the variables git reads settings from, after any `env` already carries. They
 * also reach the git commands git starts. Git before 2.31 ignores them.
 */
function configVariables(
  env: NodeJS.ProcessEnv,
  entries: ReadonlyArray<readonly [string, string]>,
): NodeJS.ProcessEnv {
  const first = Number(env['GIT_CONFIG_COUNT'] ?? 0)
  // Git refuses to run at all with a malformed count, so there is nothing to add to.
  if (!Number.isSafeInteger(first) || first < 0) return {}
  const added: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(first + entries.length) }
  entries.forEach(([key, value], index) => {
    added[`GIT_CONFIG_KEY_${first + index}`] = key
    added[`GIT_CONFIG_VALUE_${first + index}`] = value
  })
  return added
}

/** For a tool that runs git itself (gh): the settings above, and no hooks. */
export function gitGuardEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return configVariables(env, [...ALWAYS, NO_HOOKS])
}

/** Options before the command that take the next argument as their value. */
const TAKES_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace'])

function commandIndex(args: readonly string[]): number {
  let at = 0
  while (at < args.length && args[at]!.startsWith('-')) at += TAKES_VALUE.has(args[at]!) ? 2 : 1
  return at
}

/** Commands that show a diff: never through a program or a text filter the folder names. */
const SHOWS_DIFF = new Set(['diff', 'show', 'log'])
/** Commands that otherwise run `git status` in every submodule, under its own config. */
const READS_SUBMODULES = new Set(['diff', 'status'])

/** The command line of a guarded command, and which submodules git will still look into. */
type GuardedCommand = { args: string[]; submodules: SubmoduleScan }

export function guardedArgs(args: readonly string[], configured = false): GuardedCommand {
  const at = commandIndex(args)
  const command = args[at] ?? ''
  const rest = args.slice(at + 1)
  const ownChoice = rest.find((arg) => arg.startsWith('--ignore-submodules'))
  // Git looks into submodules unless it is told that what is in them does not count.
  const looksInside = ownChoice ? !/^[^=]+(?:=(?:all|dirty))?$/.test(ownChoice) : configured
  return {
    args: [
      '--no-pager',
      // Repeated on the command line for a git too old for the variables.
      ...[...ALWAYS.slice(1), NO_HOOKS].flatMap(([key, value]) => ['-c', `${key}=${value}`]),
      // A diff that finds outdated file times otherwise takes index.lock to store them, and
      // an agent's own `git add` or `git commit` fails at that moment.
      '-c',
      'diff.autoRefreshIndex=false',
      ...(configured ? [] : ['-c', 'diff.ignoreSubmodules=dirty']),
      ...args.slice(0, at),
      ...(args.length > at ? [command] : []),
      ...(SHOWS_DIFF.has(command) ? ['--no-ext-diff', '--no-textconv'] : []),
      ...(READS_SUBMODULES.has(command) && !ownChoice && !configured
        ? ['--ignore-submodules=dirty']
        : []),
      ...rest,
    ],
    submodules: looksInside ? 'all' : command === 'add' ? 'direct' : 'none',
  }
}

/** The app's environment with `extra` on it; undefined removes, names compared as Windows does. */
export function gitEnvironment(extra: GitOptions['env'] = {}): NodeJS.ProcessEnv {
  const windows = process.platform === 'win32'
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const [name, value] of Object.entries(extra)) {
    const same = (key: string) =>
      windows ? key.toUpperCase() === name.toUpperCase() : key === name
    for (const key of Object.keys(env)) if (same(key)) delete env[key]
    if (value !== undefined) env[name] = value
  }
  // Nothing here has a terminal: a credential prompt fails instead of waiting for ever.
  env['GIT_TERMINAL_PROMPT'] = '0'
  applyDesktopPath(env)
  applyTerminalLocale(env)
  // What git says is read here ("nothing to commit"), so it is not said in the system's language.
  // LC_ALL would win over that: what is left of it is how names and text are written.
  const all = env['LC_ALL']
  if (all && !/^(?:C|POSIX)\b/.test(all)) {
    env['LC_CTYPE'] = all
    delete env['LC_ALL']
  }
  env['LC_MESSAGES'] = 'C'
  return env
}

/** A repository that is on another computer is, for everyone who starts git, none. */
function asNoRepository(error: unknown): never {
  if (!(error instanceof RepositoryElsewhere)) throw error
  const said = `fatal: not a git repository: ${error.message}`
  throw new GitError(`git was not started\n${said}`, 128, said)
}

/** `env` for another repository than the one its variables name. */
function elsewhere(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const own = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|PREFIX|NAMESPACE)$/i
  return Object.fromEntries(Object.entries(env).filter(([name]) => !own.test(name)))
}

/** Commands that change nothing, whatever follows them. Not `ls-remote`: it asks another computer,
    which may take its time. */
const READS = new Set([
  'cat-file',
  'check-attr',
  'check-ignore',
  'check-ref-format',
  'diff',
  'diff-tree',
  'for-each-ref',
  'log',
  'ls-files',
  'ls-tree',
  'merge-base',
  'rev-list',
  'rev-parse',
  'show',
  'show-ref',
  'status',
])

/** Whether a command only reads, so that starting it twice does no harm. */
export function onlyReads(args: readonly string[]): boolean {
  const [command = '', ...rest] = args.slice(commandIndex(args))
  const words = rest.filter((arg) => !arg.startsWith('-'))
  const has = (option: RegExp) => rest.some((arg) => option.test(arg))
  switch (command) {
    case 'branch':
      return has(/^--(?:contains|list|show-current)$/)
    case 'config':
      return has(/^(?:--get(?:-.+)?|--list|-l)$/)
    case 'hash-object':
      return !rest.includes('-w')
    case 'remote':
      return words.length === 0 || words[0] === 'get-url'
    case 'sparse-checkout':
      return rest[0] === 'check-rules' || rest[0] === 'list'
    case 'symbolic-ref':
      return words.length < 2 && !has(/^(?:-d|--delete)$/)
    case 'worktree':
      return words[0] === 'list'
    default:
      return READS.has(command)
  }
}

/**
 * Everything a git command needs, found and guarded; each call starts it. For a caller that reads
 * the output as it comes, and sees to the time limit and the second try itself
 * (checkpoint-index.ts); everyone else uses `runGit`.
 */
export async function prepareGit(
  args: readonly string[],
  options: GitOptions,
): Promise<() => ChildProcessWithoutNullStreams> {
  const git = await gitFile(options.cwd)
  if (!git) throw new GitError('git isn’t installed (not found on PATH)', 'ENOENT')
  const env = gitEnvironment(options.env)
  const launch = (line: readonly string[], cwd: string, environment = env) => {
    if (options.signal?.aborted) throw new GitError('git was called off', null)
    return spawnOwned(git, line, {
      cwd,
      env: environment,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(options.stopAtExit ? {} : { runsPastExit: true }),
      // A clone may leave something running on purpose (the daemon that remembers a sign-in).
      ...(options.signal ? { keepGroupAfterExit: true } : {}),
    })
  }
  const cwd = await realpath(options.cwd).catch(() => options.cwd)
  if (options.userAction) {
    await refuseRepositoryElsewhere(cwd, env['GIT_DIR']).catch(asNoRepository)
    Object.assign(env, configVariables(env, ALWAYS))
    return () => launch(['-c', 'core.fsmonitor=false', ...args], options.cwd)
  }

  // A git that only reads must not hold index.lock, which fails the agent's own git.
  env['GIT_OPTIONAL_LOCKS'] = '0'
  // What git starts by name (ssh, git-lfs) is looked up in the checkout's root.
  env['PATH'] = programFolders(env['PATH'] ?? '', cwd).join(path.delimiter)
  if (process.platform === 'win32') env['NoDefaultCurrentDirectoryInExePath'] = '1'
  const base = { ...env }
  Object.assign(env, configVariables(base, [...ALWAYS, NO_HOOKS]))
  const configured = options.submodules === 'configured'
  const overridesOf = (submodules: SubmoduleScan | readonly string[]) =>
    repositoryOverrides({
      cwd,
      gitDir: env['GIT_DIR'],
      indexFile: env['GIT_INDEX_FILE'],
      submodules,
      checkout: options.checkout,
      git: (line, folder) =>
        outputOf(
          () =>
            launch([...guardedArgs([]).args, ...line], folder, {
              ...(folder === cwd ? env : elsewhere(env)),
              // Elsewhere the pattern of settings matches none whose name is not UTF-8.
              LC_ALL: 'C',
            }),
          { cwd: folder, ...(options.signal ? { signal: options.signal } : {}) },
          line,
        ),
    })
  let guarded = guardedArgs(args, configured)
  const overrides = await overridesOf(
    typeof options.submodules === 'object' ? options.submodules : guarded.submodules,
  )
    .catch((error: unknown) => {
      if (!configured) throw error
      // One submodule that cannot be read must not cost the whole answer: git stays out of them.
      guarded = guardedArgs(args)
      return overridesOf(guarded.submodules)
    })
    .catch(asNoRepository)
  Object.assign(env, configVariables(base, [...ALWAYS, NO_HOOKS, ...overrides]))
  return () => launch(guarded.args, options.cwd)
}

/**
 * Run git to its end. Rejects with a GitError when it fails, is not installed, takes too long
 * or is called off. One called off, or stopped because it said nothing (`quietMs`), has ended by
 * then, with everything it started, however long that takes: its caller removes what it wrote.
 * One stopped at another limit is not waited for longer than `killTree` does. A read that hangs
 * at its start is started once more.
 */
export async function runGit(args: readonly string[], options: GitOptions): Promise<GitOutput> {
  const { stdout, stderr } = await runGitBytes(args, options)
  return { stdout: stdout.toString('utf8'), stderr }
}

/** `runGit` with stdout as bytes, for file contents in any encoding. */
export async function runGitBytes(
  args: readonly string[],
  options: GitOptions,
): Promise<GitOutput<Buffer>> {
  return outputOf(await prepareGit(args, options), options, args)
}

/** One start of a command, and what it has printed so far. */
type Run = {
  child: ChildProcessWithoutNullStreams
  stdout: Buffer[]
  stderr: Buffer[]
  size: number
  said: number
}

/** `runGit` for a command that `start` starts; exported for its tests. */
export async function outputOf(
  start: () => ChildProcessWithoutNullStreams,
  options: Pick<
    GitOptions,
    'cwd' | 'timeoutMs' | 'quietMs' | 'signal' | 'maxBuffer' | 'input' | 'userAction'
  >,
  args: readonly string[],
  againMs = AGAIN_MS,
): Promise<GitOutput<Buffer>> {
  const { quietMs } = options
  const timeoutMs = options.timeoutMs ?? (quietMs === undefined ? TIMEOUT_MS : undefined)
  const maxBuffer = options.maxBuffer ?? STDOUT_LIMIT
  const name = `git ${args[commandIndex(args)] ?? ''}`.trim()
  const words = (run: Run) => Buffer.concat(run.stderr).toString('utf8')
  return new Promise((resolve, reject) => {
    const runs: Run[] = []
    let limit: Patience | undefined
    let quiet: Patience | undefined
    let again: NodeJS.Timeout | undefined
    let settled = false
    /** True once: for whatever decides the outcome. */
    const settle = () => {
      if (settled) return false
      settled = true
      limit?.end()
      quiet?.end()
      clearTimeout(again)
      options.signal?.removeEventListener('abort', callOff)
      return true
    }
    /** Stops one start, and where the caller removes what it wrote waits until it is gone. */
    const ended = async ({ child }: Run, silent: boolean) => {
      await killTree(child).catch(() => undefined)
      const running = child.pid && child.exitCode === null && child.signalCode === null
      const removed = options.signal?.aborted || silent
      // A slow taskkill outlives killTree's wait, and git writes on until it is through.
      if (removed && running) await new Promise<void>((gone) => child.once('close', () => gone()))
    }
    const stop = (error: GitError, silent = false) => {
      if (!settle()) return
      void Promise.all(runs.map((run) => ended(run, silent))).then(() => reject(error))
    }
    /** Stopped before its end, with what the start that got furthest had printed. */
    const cutShort = (message: string, timedOut: boolean, silent = false) => {
      const [most] = [...runs].sort((a, b) => b.size - a.size)
      stop(
        new GitError(
          message,
          null,
          most && words(most),
          most && Buffer.concat(most.stdout),
          timedOut,
        ),
        silent,
      )
    }
    const callOff = () => cutShort(`${name} was called off`, false)
    const late = (what: string, ms: number, silent = false) =>
      patience(ms, () => cutShort(`${name} ${what} ${Math.round(ms / 1000)} seconds`, true, silent))
    const launch = () => {
      const run: Run = { child: start(), stdout: [], stderr: [], size: 0, said: 0 }
      const { child, stdout, stderr } = run
      runs.push(run)
      const others = () => runs.filter((one) => one !== run)
      child.stdout.on('data', (chunk: Buffer) => {
        if (settled) return
        quiet?.refresh()
        run.size += chunk.length
        stdout.push(chunk)
        if (run.size > maxBuffer)
          stop(
            new GitError(
              `${name} printed more than ${maxBuffer} bytes`,
              'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
              words(run),
            ),
          )
      })
      child.stderr.on('data', (chunk: Buffer) => {
        if (settled) return
        quiet?.refresh()
        run.said += chunk.length
        stderr.push(chunk)
        while (run.said - stderr[0]!.length >= STDERR_KEPT) run.said -= stderr.shift()!.length
      })
      child.once('error', (error: NodeJS.ErrnoException) => {
        // One that didn't start leaves the answer to the other, where there is one.
        if (!settled && others().length > 0) return void runs.splice(runs.indexOf(run), 1)
        if (settle()) reject(new GitError(error.message, error.code ?? null))
      })
      child.once('close', (code, signal) => {
        // It never ran: the other start has the answer, the one under way or the one to come.
        if (code === NEVER_RAN && run.size + run.said === 0 && (others().length > 0 || again))
          return void runs.splice(runs.indexOf(run), 1)
        if (!settle()) return
        for (const other of others()) leaveRunning(other.child, NOT_NEEDED_MS)
        if (code === 0) return resolve({ stdout: Buffer.concat(stdout), stderr: words(run) })
        reject(
          new GitError(
            `${name} failed (${signal ?? `exit code ${code}`})\n${words(run)}`.trim(),
            code,
            words(run),
            Buffer.concat(stdout),
          ),
        )
      })
      // Git that ends before it read everything closes the pipe; its exit code says why.
      child.stdin.on('error', () => undefined)
      child.stdin.end(options.input)
    }
    launch()
    if (timeoutMs !== undefined) limit = late('did not finish within', timeoutMs)
    if (quietMs !== undefined) quiet = late('printed nothing for', quietMs, true)
    options.signal?.addEventListener('abort', callOff, { once: true })
    if (options.signal?.aborted) return callOff()
    if (options.userAction || !onlyReads(args)) return
    again = setTimeout(
      () => {
        again = undefined
        if (runs.some((run) => run.size + run.said > 0)) return
        try {
          launch()
          limit?.refresh()
          quiet?.refresh()
        } catch (error) {
          // The first one may still answer, unless it never ran.
          if (runs.length === 0 && settle()) reject(error)
        }
      },
      Math.min(againMs, Math.min(timeoutMs ?? Infinity, quietMs ?? Infinity) / 2),
    )
  })
}
