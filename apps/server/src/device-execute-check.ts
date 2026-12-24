/**
 * Runs the program a person registered on this computer for work from another one. The program
 * and its arguments are theirs; nothing of the request reaches the command line. It runs in the
 * prepared copy of the project, without a shell and without this app's or the user's secrets.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { insideWorkspace, killTree, spawnCli } from '@harness/proc'
import { programFolders } from '@harness/proc/locate'
import type { FleetRecipe } from '@harness/contracts'
import {
  DEVICE_OUTPUT_MAX,
  DeviceCleanupError,
  endOf,
  plain,
  untilAborted,
  type DeviceResult,
} from './device-execute-output.js'
import { safeCommandEnvironment } from './safe-command-environment.js'

/** How long output may still come after the program itself ended. */
const LAST_OUTPUT_MS = 1_000
/** Progress goes out at most this often, and only the end of what came meanwhile. */
const PROGRESS_MS = 250
const PROGRESS_MAX = 4_000

/** Where toolchains are, and how the system is set up: places, never secrets. */
const PASSED_ON = [
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'JAVA_HOME',
  'ANDROID_HOME',
  'ANDROID_SDK_ROOT',
  'DEVELOPER_DIR',
  'DOTNET_ROOT',
  'GOROOT',
  'RUSTUP_HOME',
  'SYSTEMDRIVE',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
]

/**
 * The environment of a check: `home` is a folder of its own, so that what tools keep there is no
 * change of the project. Programs come from the user's PATH without any project's own folders.
 */
export function deviceCheckEnvironment(cwd: string, home: string): NodeJS.ProcessEnv {
  const environment = safeCommandEnvironment(home, home)
  for (const name of PASSED_ON) {
    const value = process.env[name]
    if (value !== undefined) environment[name] = value
  }
  environment['PATH'] = programFolders(environment['PATH'] ?? '', cwd)
    .filter((folder) => !/[\\/]node_modules[\\/]\.bin[\\/]?$/.test(folder))
    .join(path.delimiter)
  return environment
}

/** A name to look up on PATH, a full path, or a file of the project such as `./gradlew`. */
function programOf(executable: string, cwd: string): string {
  if (path.isAbsolute(executable) || !/[\\/]/.test(executable)) return executable
  const relative = path.normalize(executable)
  if (!insideWorkspace(relative, cwd))
    throw new Error(`“${executable}” is not a program inside the project.`)
  return path.join(cwd, relative)
}

export async function runDeviceCheck({
  recipe,
  cwd,
  signal,
  log,
}: {
  recipe: Extract<FleetRecipe, { kind: 'check' }>
  cwd: string
  signal: AbortSignal
  log: (text: string) => void
}): Promise<DeviceResult> {
  signal.throwIfAborted()
  const program = programOf(recipe.executable, cwd)
  // By its real name: tools that compare paths trip over macOS's /var link.
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tastecode-device-')))
  try {
    return await run(program, recipe, cwd, deviceCheckEnvironment(cwd, home), signal, log)
  } finally {
    // Never worth failing a run over; the system clears its temporary folder.
    await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}

async function run(
  program: string,
  recipe: { executable: string; args: string[] },
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  log: (text: string) => void,
): Promise<DeviceResult> {
  signal.throwIfAborted()
  const child = spawnCli(program, recipe.args, { cwd, env, replaceEnv: true })
  let output = ''
  let fresh = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const tell = () => {
    clearTimeout(timer)
    timer = undefined
    const text = plain(endOf(fresh, PROGRESS_MAX))
    fresh = ''
    if (text.trim()) log(text)
  }
  const take = (chunk: string) => {
    output += chunk
    fresh += chunk
    if (output.length > DEVICE_OUTPUT_MAX * 4) output = endOf(output, DEVICE_OUTPUT_MAX * 2)
    if (fresh.length > PROGRESS_MAX * 4) fresh = endOf(fresh, PROGRESS_MAX)
    timer ??= setTimeout(tell, PROGRESS_MS)
  }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', take)
  }
  // Nobody answers it. A program that ends before it reads leaves a broken pipe behind.
  child.stdin.on('error', () => undefined)
  child.stdin.end()

  const ended = new Promise<number>((resolve, reject) => {
    const settle = (code: number | null, by: NodeJS.Signals | null) =>
      resolve(code ?? 128 + (by ? os.constants.signals[by] : 0))
    child.once('error', (error: NodeJS.ErrnoException) =>
      reject(
        error.code === 'ENOENT'
          ? new Error(`“${recipe.executable}” was not found on this computer.`, { cause: error })
          : error,
      ),
    )
    child.once('close', settle)
    // Something it left running may hold its output open for good.
    child.once('exit', (code, by) => setTimeout(() => settle(code, by), LAST_OUTPUT_MS).unref())
  })
  try {
    const exitCode = await untilAborted(ended, signal)
    tell()
    return { exitCode, output: endOf(plain(output), DEVICE_OUTPUT_MAX) }
  } finally {
    clearTimeout(timer)
    await stopped(child)
  }
}

/** Ends the program with everything it started, and makes sure that it is gone. */
async function stopped(child: ReturnType<typeof spawnCli>): Promise<void> {
  try {
    await killTree(child)
  } catch (error) {
    throw new DeviceCleanupError(error)
  }
  // Windows can still be ending a large tree when killTree stops waiting for it.
  if (child.pid && child.exitCode === null && child.signalCode === null)
    throw new DeviceCleanupError('the program is still running')
}
