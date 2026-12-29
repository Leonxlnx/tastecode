import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { applyDesktopPath, applyTerminalLocale } from './desktop-path.js'
import { killTree, leaveRunning, spawnOwned } from './kill.js'
import {
  invalidateCommandCache,
  isFileAsync,
  resolveExecutable,
  resolveWindowsExecutable,
  resolveWindowsExecutableAsync,
  systemProgram,
} from './locate.js'
import { patience } from './patience.js'

export { invalidateCommandCache } from './locate.js'

const commandOverrides = new Map<string, string>()

/** Override a named provider command; existing children are unaffected. */
export function setCommandOverride(command: string, executable?: string): void {
  if (executable === undefined) commandOverrides.delete(command)
  else commandOverrides.set(command, executable)
  invalidateCommandCache()
}

export function commandOverride(command: string): string | undefined {
  return commandOverrides.get(command)
}

const commandEnvironments = new Map<string, NodeJS.ProcessEnv>()

/** A command's name without its folder or extension, as the environments are keyed. */
function commandName(command: string): string {
  return path.win32.parse(command).name.toLowerCase()
}

/**
 * Variables every start of a named command gets on top of its own, whatever
 * folder it is started from (`agy`, `C:\...\agy.exe`); none clears them. For
 * a CLI that keeps its sign-in somewhere no variable of its own can move
 * (signed-out-start.ts).
 */
export function setCommandEnvironment(command: string, environment?: NodeJS.ProcessEnv): void {
  if (environment === undefined) commandEnvironments.delete(commandName(command))
  else commandEnvironments.set(commandName(command), environment)
}

export function commandEnvironment(command: string): NodeJS.ProcessEnv | undefined {
  return commandEnvironments.get(commandName(command))
}

/**
 * Spawn a CLI that may have been installed as an npm shim.
 *
 * On Windows, `codex` is `codex.cmd` and `claude` is `claude.cmd` — batch
 * files. `spawn('codex')` fails with EINVAL because CreateProcess cannot
 * execute a .cmd directly; it has to go through cmd.exe. This is the single
 * most common way a cross-platform agent wrapper breaks on Windows, so every
 * adapter shares this one implementation rather than each rediscovering it.
 *
 * Native executables bypass the shell. Batch shims need both Windows argv
 * quoting and cmd escaping; Node's default argv quoting alone is not enough.
 *
 * Neither the command nor a program its shim names is ever taken from `cwd`
 * (see locate.ts), which is usually a project the user opened.
 */
export function spawnCli(
  command: string,
  args: string[],
  options: {
    cwd?: string
    env?: NodeJS.ProcessEnv
    replaceEnv?: boolean
    keepGroupAfterExit?: boolean
  } = {},
): ChildProcessWithoutNullStreams {
  const named = commandEnvironment(command)
  command = commandOverride(command) ?? command
  const added = named ?? commandEnvironment(command)
  const spawnOptions = {
    ...(!(options.cwd === undefined) ? { cwd: options.cwd } : {}),
    env: added ? { ...childEnvironment(options), ...added } : childEnvironment(options),
    stdio: ['pipe', 'pipe', 'pipe'] satisfies ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    ...(options.keepGroupAfterExit ? { keepGroupAfterExit: true } : {}),
  }

  if (process.platform === 'win32') {
    if (/\.(?:exe|com)$/i.test(command)) return spawnOwned(command, args, spawnOptions)
    const resolved = resolveWindowsExecutable(command, spawnOptions.env, options.cwd)
    const executable = resolved ?? command
    if (/\.(?:exe|com)$/i.test(executable)) return spawnOwned(executable, args, spawnOptions)
    const batch = /\.(?:cmd|bat)$/i.test(executable)
    const shellCommand = windowsCliCommand(executable, args, batch)
    // By its full path: a bare cmd.exe would be looked for in cwd first.
    return spawnOwned(systemProgram('cmd'), ['/d', '/s', '/v:off', '/c', `"${shellCommand}"`], {
      ...spawnOptions,
      ...(resolved && !shadowsShim(resolved, options.cwd ?? process.cwd(), spawnOptions.env)
        ? {}
        : {
            env: { ...(spawnOptions.env ?? process.env), NoDefaultCurrentDirectoryInExePath: '1' },
          }),
      windowsVerbatimArguments: true,
    })
  }
  return spawnOwned(command, args, spawnOptions)
}

/**
 * Whether `cwd` holds a program that a .cmd shim names, such as the `node` most shims start.
 *
 * cmd.exe looks for a name in its working folder before PATH unless
 * NoDefaultCurrentDirectoryInExePath is set. The CLI and every shell it opens inherit that
 * variable, and there it would stop scripts that work in the user's own terminal
 * (`cd android && gradlew assembleDebug`), so it is set only for a folder where the shim
 * itself could start the wrong program.
 */
function shadowsShim(shim: string, cwd: string, environment = process.env): boolean {
  const pathExt = Object.entries(environment).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1]
  const extensions = (pathExt ?? '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';')
  let programs: string[]
  try {
    programs = readdirSync(cwd)
      .map((name) => path.win32.parse(name.toLowerCase()))
      .filter(({ ext }) => ext !== '' && extensions.includes(ext))
      .map(({ name }) => name)
  } catch {
    // No such folder: the start fails by itself.
    return false
  }
  if (programs.length === 0) return false
  try {
    const words = new Set(
      readFileSync(shim, 'utf8')
        .toLowerCase()
        .split(/[^\w.+-]+/),
    )
    return programs.some(
      (name) => words.has(name) || extensions.some((ext) => words.has(name + ext)),
    )
  } catch {
    return true
  }
}

/**
 * How long a prompt an engine may pass as one command-line argument, in
 * UTF-16 code units, leaving room for its other arguments. Windows caps a
 * whole command line at 32,767 characters and quoting can double a prompt
 * full of quotes; Linux caps one argument at 128 KiB, which three-byte
 * characters reach at about 43,000; macOS shares about 1 MiB between all
 * arguments and the environment.
 */
export function argumentPromptLimit(platform: NodeJS.Platform = process.platform): number {
  if (platform === 'win32') return 15_000
  if (platform === 'darwin') return 250_000
  return 40_000
}

const CMD_META = /([()[\]%!^"`<>&|;, *?\t\v\f])/g

function escapeCmdToken(value: string): string {
  // cmd cannot carry literal line breaks safely. Multiline CLI bodies belong on stdin.
  if (/[\r\n\0]/.test(value)) {
    throw new Error('Windows batch commands cannot contain line breaks or NUL bytes')
  }
  return value.replace(CMD_META, '^$1')
}

/** Command text for cmd.exe /d /s /v:off /c, with no shell interpolation. */
export function windowsCliCommand(executable: string, args: string[], batch: boolean): string {
  return [
    escapeCmdToken(path.win32.normalize(executable)),
    ...args.map((argument) => quoteCmdArgument(argument, batch)),
  ].join(' ')
}

export function quoteCmdArgument(value: string, batch = false): string {
  if (value && !/[\s()[\]%!^"`<>&|;,*?\0]/.test(value)) return value
  let quoted = '"'
  let backslashes = 0
  for (const character of value) {
    if (character === '\\') {
      backslashes += 1
      continue
    }
    quoted += '\\'.repeat(character === '"' ? backslashes * 2 + 1 : backslashes) + character
    backslashes = 0
  }
  quoted += '\\'.repeat(backslashes * 2) + '"'
  const escaped = escapeCmdToken(quoted)
  // A forwarding .cmd shim parses %* a second time before starting its executable.
  return batch ? escapeCmdToken(escaped) : escaped
}

/**
 * Where a command would be found on the desktop-safe PATH, without running it.
 * `outside` names a folder the program must not come from: the project it runs in.
 *
 * On Windows this is the same PATH × PATHEXT lookup spawnCli launches from, and
 * it fills the same cache, so detection and launching agree, the working
 * directory is never searched, and the first launch after detection is cheap.
 */
export function locateCommand(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
  outside?: string,
): Promise<string | undefined> {
  command = commandOverride(command) ?? command
  if (process.platform !== 'win32')
    return Promise.resolve(resolveExecutable(command, environment, outside))
  const env = { ...environment }
  applyDesktopPath(env)
  return resolveWindowsExecutableAsync(command, env, outside)
}

/**
 * locateCommand for a caller that must name the file it spawns right now,
 * such as an adapter that starts a native executable with spawnOwned. Same
 * desktop PATH, same order and the same cache; a repeated lookup costs one stat.
 */
export function locateCommandSync(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  command = commandOverride(command) ?? command
  if (process.platform !== 'win32') return resolveExecutable(command, environment)
  const env = { ...environment }
  applyDesktopPath(env)
  return resolveWindowsExecutable(command, env)
}

/** npm's forwarding shim for a package whose bin is a native executable, LF line ends. */
const NPM_NATIVE_SHIM =
  /^@ECHO off\nGOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT \/b\n:start\nSETLOCAL\nCALL :find_dp0\n"%dp0%\\([^"%\n]+\.exe)"[ \t]+%\*$/i

/**
 * The native executable an npm shim forwards to, on Windows.
 *
 * npm installs a CLI that ships a Windows binary (opencode-ai, for one) as a
 * `.cmd` file whose only work is to start `node_modules\...\<name>.exe`.
 * Launched through it, the real program is cmd.exe's child: the pid a caller
 * holds is the shim's, and a long-lived server can outlive a cleanup that only
 * reached cmd.exe. Starting the executable directly avoids both. Any other
 * shim, a node script among them, gives undefined, and the caller keeps
 * launching the command as before.
 */
export async function nativeShimTarget(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (process.platform !== 'win32' || commandOverride(command)) return undefined
  const shim = await locateCommand(command, environment)
  if (!shim || !/\.cmd$/i.test(shim)) return undefined
  let text: string
  try {
    text = await readFile(shim, 'utf8')
  } catch {
    return undefined
  }
  const target = NPM_NATIVE_SHIM.exec(text.replace(/\r\n/g, '\n').trim())?.[1]
  if (!target) return undefined
  const executable = path.win32.join(path.win32.dirname(shim), target)
  return (await isFileAsync(executable)) ? executable : undefined
}

/**
 * Whether a command exists on PATH.
 *
 * Asked with a PATH lookup rather than by running the thing: agent CLIs open
 * browsers, start sessions, and print banners on first launch, none of which
 * is an acceptable side effect of drawing a list.
 */
export async function isInstalled(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return (await locateCommand(command, environment)) !== undefined
}

function childEnvironment(options: {
  env?: NodeJS.ProcessEnv
  replaceEnv?: boolean
}): NodeJS.ProcessEnv | undefined {
  if (options.replaceEnv) return options.env
  const env = { ...process.env, ...options.env }
  applyDesktopPath(env)
  applyTerminalLocale(env)
  return env
}

/**
 * How long a short question to a CLI may take. `codex login status` took up to 11 s and a
 * `--version` up to 7 s on a busy computer: given up after 5, they were asked again and again,
 * and a sign-in that is there read as unknown, which starts a whole agent to find out.
 */
const SHORT_COMMAND_TIMEOUT_MS = 30_000

/**
 * A CLI's own version string, or undefined if it will not say.
 *
 * Every vendor formats this differently and some print startup noise first, so
 * this takes the first line that contains a version-looking number rather than
 * trusting position. Reporting nothing beats reporting a deprecation warning as
 * if it were a version.
 */
export async function commandVersion(
  command: string,
  timeoutMs = SHORT_COMMAND_TIMEOUT_MS,
): Promise<string | undefined> {
  if (process.platform !== 'win32' && !commandOverride(command)) {
    const executable = resolveExecutable(command)
    if (executable) {
      try {
        const target = path.basename(realpathSync(executable))
        const linkedVersion = /^v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)$/.exec(target)?.[1]
        if (linkedVersion) return linkedVersion
      } catch {
        // The command can disappear between PATH lookup and realpath. Let the
        // normal process fallback report that race as an unavailable version.
      }
    }
  }

  return spawnCommandVersion(command, timeoutMs)
}

async function spawnCommandVersion(
  command: string,
  timeoutMs: number,
): Promise<string | undefined> {
  try {
    const child = spawnCli(command, ['--version'])
    const captured = capture(child, timeoutMs, 64 * 1024, commandLabel(command), 'leave')
    endStdin(child)
    const { stdout } = await captured
    return (
      stdout
        .split('\n')
        .find((entry) => /\d+\.\d+/.test(entry))
        ?.trim() || undefined
    )
  } catch {
    return undefined
  }
}

/**
 * Run a short, non-interactive CLI command and capture its public output.
 * `env` is laid over the inherited environment, as with spawnCli, such as the
 * variable that points a CLI at one account's config folder.
 */
export function runCli(
  command: string,
  args: string[],
  timeoutMs = SHORT_COMMAND_TIMEOUT_MS,
  options: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): Promise<{ code: number | null; stdout: string; stderr?: string | undefined }> {
  const child = spawnCli(command, args, options)
  const captured = capture(child, timeoutMs, 1024 * 1024, commandLabel(command), 'leave')
  endStdin(child)
  return captured
}

/**
 * Send EOF to a command that gets no input. spawnCli opens stdin as a pipe, and
 * a CLI that reads it until EOF would otherwise wait for the time limit.
 */
function endStdin(child: ChildProcessWithoutNullStreams): void {
  // A child that exits or fails to start before reading leaves a broken pipe;
  // captureCli already reports that through the child's own events.
  child.stdin.on('error', () => undefined)
  child.stdin.end()
}

/**
 * Bound combined stdout/stderr before retaining bytes; settle only after owned cleanup.
 * stdin stays open: callers that send a request body write and end it themselves.
 */
export function captureCli(
  child: ChildProcessWithoutNullStreams,
  timeoutMs = SHORT_COMMAND_TIMEOUT_MS,
  maxBytes = 1024 * 1024,
  /** The command's name for the timeout message, such as `cursor-agent`. */
  label?: string,
): Promise<CapturedCli> {
  return capture(child, timeoutMs, maxBytes, label, 'stop')
}

/**
 * `stop` ends the command's tree at the limit. `leave`, for runCli and
 * commandVersion, stops waiting at the limit but lets the command finish by
 * itself (`leaveRunning`): on a loaded PC these short checks are slow, not
 * stuck, and stopping each one cost taskkill runs that held the event loop.
 */
function capture(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
  maxBytes: number,
  label: string | undefined,
  onTimeout: 'stop' | 'leave',
): Promise<CapturedCli> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let bytes = 0
    let settled = false
    const finish = (result: CapturedCli | Error, leave = false) => {
      if (settled) return
      settled = true
      limit.end()
      // Handlers keep draining pipes but cannot retain more output after failure.
      stdout = ''
      stderr = ''
      if (leave) {
        leaveRunning(child)
        reject(result)
        return
      }
      void killTree(child).then(() => {
        if (result instanceof Error) reject(result)
        else resolve(result)
      }, reject)
    }
    const limit = patience(timeoutMs, () => {
      finish(
        new Error(`${label ?? 'The CLI'} did not answer within ${timeLimit(timeoutMs)}.`),
        onTimeout === 'leave',
      )
    })
    const append = (chunk: string, stream: 'stdout' | 'stderr') => {
      if (settled) return
      const size = Buffer.byteLength(chunk)
      if (size > maxBytes - bytes) {
        finish(new Error('CLI output exceeded the size limit. Reduce command output and retry.'))
        return
      }
      bytes += size
      if (stream === 'stdout') stdout += chunk
      else stderr += chunk
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => append(chunk, 'stdout'))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => append(chunk, 'stderr'))
    child.on('error', () =>
      finish(new Error('CLI could not start. Check the executable and permissions.')),
    )
    // Exit can precede the final bytes in inherited pipes.
    child.on('close', (code, signal) => finish({ code, signal, stdout, stderr }))
  })
}

/** `cursor-agent` for `C:\...\cursor-agent.cmd`: the name a user would type. */
function commandLabel(command: string): string {
  return path.basename(command).replace(/\.(?:cmd|bat|exe|com)$/i, '')
}

function timeLimit(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  const seconds = Math.round(ms / 1000)
  return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
}

export type CapturedCli = {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}
