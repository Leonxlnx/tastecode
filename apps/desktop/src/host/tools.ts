/**
 * Finding and starting the agents' command-line tools, and talking to one over its stdin
 * and stdout a line of JSON at a time (Claude Code's control messages and Codex's
 * app-server both work that way).
 *
 * Yolren never opens a file that holds a sign-in and never sees a token: it asks the tools,
 * which keep their own sign-ins. What it has to get right is how it starts and stops them.
 * Each tool renews its sign-in as it starts, and a renewal spends the old token: two starts
 * at once on one sign-in, or a process killed part-way, can leave that sign-in broken. So
 * starts on one sign-in folder go one at a time (`oneAtATime`), and a process is let go by
 * closing its input and waiting for it to finish; it's only told to stop if it hangs.
 */
import {
  execFile,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { spawnCli } from '@harness/proc/cli'
import { killTree, spawnOwned } from '@harness/proc/kill'

const isWindows = process.platform === 'win32'

/**
 * A tool that was found: its file, and the environment to start it in. `shim` is a Windows
 * .cmd that only runs through the shell; `lead` goes before the arguments (the script, when a
 * shim's own program is a Node script started with node).
 */
export type Tool = { file: string; env: NodeJS.ProcessEnv; shim: boolean; lead?: string[] }

/** Folders tools get installed to that an app opened from Finder or a launcher isn't told
    about (its PATH is the system's bare one). */
function usualDirs(): string[] {
  const home = homedir()
  if (isWindows) {
    const roaming = process.env['APPDATA'] ?? join(home, 'AppData', 'Roaming')
    const local = process.env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local')
    return [
      // Claude Code's own installer.
      join(home, '.local', 'bin'),
      join(roaming, 'npm'),
      join(local, 'pnpm'),
      join(home, '.bun', 'bin'),
      join(local, 'Volta', 'bin'),
      join(home, 'scoop', 'shims'),
      join(local, 'Microsoft', 'WinGet', 'Links'),
      join(local, 'Programs', 'GitHub CLI'),
      join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'GitHub CLI'),
      join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'nodejs'),
    ]
  }
  return [
    join(home, '.local/bin'),
    join(home, '.claude/local'),
    join(home, 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.npm-global/bin'),
    join(home, '.bun/bin'),
    join(home, '.volta/bin'),
    join(home, 'Library/pnpm'),
    join(home, '.local/share/pnpm'),
  ]
}

const split = (path: string | undefined) => (path ?? '').split(delimiter).filter(Boolean)
const unique = (dirs: string[]) => [...new Set(dirs)]

/** The folders known without asking anything: the app's own PATH, then the usual ones. */
const quickDirs = () =>
  unique([...split(process.env['PATH'] ?? process.env['Path']), ...usualDirs()])

/** One PATH value from the registry, its %VARIABLES% filled in ([] if it isn't there). */
function registryPath(key: string): Promise<string[]> {
  return new Promise((done) => {
    execFile(
      'reg',
      ['query', key, '/v', 'Path'],
      { timeout: 5000, encoding: 'utf8', windowsHide: true },
      (_error, stdout) => {
        const value = /\sPath\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(stdout ?? '')?.[1]?.trim()
        const filled = (value ?? '').replace(/%([^%]+)%/g, (all, name: string) => {
          return process.env[name] ?? all
        })
        done(split(filled))
      },
    )
  })
}

let asked: Promise<string[]> | undefined
/**
 * The PATH the user's shell sets up (version managers put node, and tools installed with
 * it, on it), asked of an interactive login shell once. Its answer is read from between
 * two marks, since such a shell may print anything else around it. On Windows a new
 * terminal's PATH is the one saved in the registry, the machine's then yours, which takes
 * in tools installed since the app was started (it keeps the PATH it was started with).
 */
function shellDirs(): Promise<string[]> {
  if (isWindows) {
    return (asked ??= Promise.all([
      registryPath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'),
      registryPath('HKCU\\Environment'),
    ]).then((both) => both.flat()))
  }
  return (asked ??= new Promise<string[]>((done) => {
    const shell = process.env['SHELL'] ?? '/bin/sh'
    const child = execFile(
      shell,
      ['-ilc', 'printf "\\n<yolren-path>%s</yolren-path>\\n" "$PATH"'],
      { timeout: 5000, encoding: 'utf8', maxBuffer: 1 << 20 },
      (_error, stdout) => done(split(/<yolren-path>(.*)<\/yolren-path>/.exec(stdout ?? '')?.[1])),
    )
    child.stdin?.end()
  }))
}

/** A file that can be run, by name, in the first of `dirs` that has it. */
function findIn(name: string, dirs: string[]): { file: string; shim: boolean } | null {
  // A .cmd is npm's shim for a script: it only runs through the shell.
  const names = isWindows ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const dir of dirs)
    for (const each of names) {
      const file = join(dir, each)
      try {
        if (!statSync(file).isFile()) continue
        if (!isWindows) accessSync(file, constants.X_OK)
        return { file, shim: each.endsWith('.cmd') }
      } catch {
        // not here
      }
    }
  return null
}

/** Starts with `#!`: a script, which needs its interpreter (node) on the PATH as well. */
function isScript(file: string): boolean {
  try {
    const fd = openSync(file, 'r')
    const head = Buffer.alloc(2)
    readSync(fd, head, 0, 2, 0)
    closeSync(fd)
    return head.toString('latin1') === '#!'
  } catch {
    return false
  }
}

/**
 * What an npm or pnpm .cmd shim runs, so it can be started directly: the program it names
 * (a .exe, as Claude Code's package has, or a Node script, as Codex's has, with the node
 * beside the shim or on `dirs`). Through the shell instead, stopping it stopped only the
 * shell and left the tool running. Null when the shim doesn't read as one of those; it's then
 * run through the shell after all.
 */
function unshim(file: string, dirs: string[]): { file: string; lead?: string[] } | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const here = dirname(file)
  const targets = [...text.matchAll(/"(%~?dp0%?[^"]+\.(?:exe|c?js|mjs))"/gi)]
    .map((match) => join(here, match[1]!.replace(/^%~?dp0%?\\?/i, '')))
    .filter((path) => !/[\\/]node\.exe$/i.test(path) && existsSync(path))
  const target = targets.at(-1)
  if (!target) return null
  if (/\.exe$/i.test(target)) return { file: target }
  const node =
    [join(here, 'node.exe')].find((path) => existsSync(path)) ?? findIn('node', dirs)?.file
  return node && /\.exe$/i.test(node) ? { file: node, lead: [target] } : null
}

const found = new Map<string, Tool>()

/**
 * Finds a tool by name. Quick when the app's own PATH or a usual folder has it; only when
 * it isn't there, or it's a script whose interpreter isn't, is the user's shell asked for
 * its PATH. A tool once found is kept (and looked for again if its file goes).
 */
export async function locate(name: string): Promise<Tool | null> {
  const known = found.get(name)
  if (known && existsSync(known.file) && known.lead?.every((path) => existsSync(path)) !== false)
    return known
  found.delete(name)
  let dirs = quickDirs()
  let hit = findIn(name, dirs)
  if (!hit || (!isWindows && isScript(hit.file) && !findIn('node', dirs))) {
    dirs = unique([...dirs, ...(await shellDirs())])
    hit = findIn(name, dirs)
  }
  if (!hit) return null
  const direct = hit.shim ? unshim(hit.file, dirs) : null
  const tool: Tool = {
    ...hit,
    ...(direct ? { ...direct, shim: false } : {}),
    env: { ...process.env, PATH: dirs.join(delimiter) },
  }
  found.set(name, tool)
  return tool
}

/**
 * Starts a tool: directly, or (a .cmd shim on Windows that couldn't be read) through
 * TasteCode's `spawnCli`, which routes it through cmd.exe with every argument escaped for
 * cmd. Either way the process is owned as a tree, so stopping it stops what it started.
 */
function start(
  tool: Tool,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): ChildProcessWithoutNullStreams {
  const env = { ...tool.env, ...options.env }
  if (tool.shim) {
    return spawnCli(tool.file, args, {
      env,
      replaceEnv: true,
      ...(options.cwd ? { cwd: options.cwd } : {}),
    })
  }
  return spawnOwned(tool.file, [...(tool.lead ?? []), ...args], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  })
}

/** The most a tool may print before it counts as runaway and is stopped. */
const OUTPUT_MAX = 4 << 20

/** Runs a tool to its end: its exit code (null if it couldn't run or took too long) and
    what it printed. Never throws. */
export function runTool(
  tool: Tool,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number; cwd?: string } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = start(tool, args, options)
    } catch {
      done({ code: null, stdout: '', stderr: '' })
      return
    }
    let stdout = ''
    let stderr = ''
    let failed = false
    const stop = () => {
      failed = true
      void killTree(child).catch(() => {})
    }
    const timer = setTimeout(stop, options.timeout ?? 15_000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > OUTPUT_MAX) stop()
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
      if (stderr.length > OUTPUT_MAX) stop()
    })
    child.stdin.on('error', () => {})
    child.stdin.end()
    let settled = false
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done({ code: failed ? null : code, stdout, stderr })
    }
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code))
  })
}

/** Starts a tool that runs a while (a sign-in), its output piped back. */
export function startTool(tool: Tool, args: string[], env: NodeJS.ProcessEnv = {}) {
  return start(tool, args, { env })
}

/** Stops a tool started here, with everything it started. */
export function stopTool(child: ChildProcess): void {
  void killTree(child).catch(() => {})
}

const lines = new Map<string, Promise<void>>()

/**
 * Runs `task` once everything asked before it for the same `key` has finished: a key is a
 * sign-in folder, so no two processes ever start on one sign-in together. Other keys don't
 * wait.
 */
export function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (lines.get(key) ?? Promise.resolve()).then(task)
  const tail = run.then(
    () => {},
    () => {},
  )
  lines.set(key, tail)
  void tail.then(() => {
    if (lines.get(key) === tail) lines.delete(key)
  })
  return run
}

/** After its input closes, how long a process has to finish by itself, and then how long
    after being told to stop before it's killed. */
const FINISH_MS = 6000
const STOP_MS = 2000
/** The most of one line that's kept (a runaway line is dropped, not buffered for ever). */
const LINE_MAX = 8 << 20

/**
 * A tool running with its stdin and stdout as lines of JSON. `onMessage` gets each line
 * that parses to an object; anything else it prints is ignored.
 */
export class JsonLines {
  private readonly child: ChildProcessWithoutNullStreams
  private buffer = ''
  private ended = false
  /** Its exit code, once it's gone (null: it was stopped, or never ran). */
  readonly exited: Promise<number | null>
  /** The last of what it wrote to stderr, for saying why it failed. */
  said = ''
  onMessage: (message: Record<string, unknown>) => void = () => {}

  constructor(tool: Tool, args: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string } = {}) {
    this.child = start(tool, args, options)
    this.exited = new Promise((done) => {
      this.child.on('error', () => done(null))
      this.child.on('exit', (code) => done(code))
    })
    void this.exited.then(() => (this.ended = true))
    this.child.stdin.on('error', () => {})
    this.child.stderr.on('data', (data: Buffer) => {
      this.said = (this.said + data.toString()).slice(-2000)
    })
    this.child.stdout.on('data', (data: Buffer) => {
      this.buffer += data.toString()
      for (let end = this.buffer.indexOf('\n'); end >= 0; end = this.buffer.indexOf('\n')) {
        const line = this.buffer.slice(0, end).trim()
        this.buffer = this.buffer.slice(end + 1)
        if (!line.startsWith('{')) continue
        try {
          this.onMessage(JSON.parse(line) as Record<string, unknown>)
        } catch {
          // not JSON: something else it printed
        }
      }
      if (this.buffer.length > LINE_MAX) this.buffer = ''
    })
  }

  get alive() {
    return !this.ended
  }

  write(message: unknown) {
    if (this.ended || !this.child.stdin.writable) return false
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
    return true
  }

  /**
   * Lets it go: its input closes and it finishes what it's doing (writing a renewed sign-in
   * among it). Only one that's still there after FINISH_MS is told to stop, then killed.
   * `now` skips the wait, for a process that holds no sign-in yet (a sign-in page nobody
   * finished).
   */
  async close(now = false): Promise<void> {
    if (this.ended) return
    this.child.stdin.end()
    const gone = (ms: number) =>
      Promise.race([
        this.exited.then(() => true),
        new Promise<boolean>((done) => setTimeout(() => done(false), ms).unref()),
      ])
    if (await gone(now ? 300 : FINISH_MS)) return
    // Told to stop as a tree: a tool started through a shim leaves its program running when
    // only the shim goes.
    await Promise.race([
      killTree(this.child).catch(() => {}),
      new Promise<void>((done) => setTimeout(done, STOP_MS * 2).unref()),
    ])
  }
}

/**
 * An address a browser may be handed: https anywhere, plain http only on this machine
 * (localhost, 127.0.0.1, [::1]: a dev server a chat links to). Anything else, null.
 */
export function webAddress(address: string): string | null {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }
  if (url.protocol === 'https:') return url.href
  if (url.protocol !== 'http:') return null
  const host = url.hostname.replace(/\.$/, '')
  const loopback =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  return loopback ? url.href : null
}

/**
 * Opens a page in the user's browser: https, or plain http on this machine (`webAddress`). The
 * address can come from an agent's text, and goes to the system's opener as one argument,
 * never through a shell.
 */
export function openInBrowser(address: string): boolean {
  const href = webAddress(address)
  if (!href) return false
  const [file, args] =
    process.platform === 'darwin'
      ? ['open', [href]]
      : isWindows
        ? ['rundll32', ['url.dll,FileProtocolHandler', href]]
        : ['xdg-open', [href]]
  execFile(file, args, { windowsHide: true }, () => {})
  return true
}

/** A promise that fails with `what` if it takes longer than `ms`. */
export function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms)
    timer.unref()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}
