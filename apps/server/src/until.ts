/**
 * A chat that works until a command passes (`thread.setUntil`): when its agent has finished
 * and nothing waits, the command runs in the chat's folder the way the in-app terminal starts
 * one. While it fails, the end of its output goes to the agent as the next prompt, a set
 * number of times at most.
 *
 * The user comes first: their messages go before a check, and a turn that starts ends a check
 * under way. It lives as long as the app: after a restart the chat says that it ended.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { locateCommandSync } from '@harness/proc'
import { killTree, spawnOwned } from '@harness/proc/kill'
import type { ThreadUntil } from '@harness/contracts'
import { UNTIL_ROUNDS } from '@harness/contracts'
import { sliceCodeUnits } from './slice-code-units.js'
import { platformShell, terminalEnvironment } from './terminal.js'

/** The longest one run of the command may take. */
export const UNTIL_CHECK_LIMIT_MS = 10 * 60_000
/** The end of what a command prints that is kept while it runs. */
const KEEP_CHARACTERS = 256 * 1024
/** What of it goes to the agent: the rule for a failed job's log in the pull request panel. */
const TAIL_LINES = 60
const TAIL_CHARACTERS = 6_000
const LINE_CHARACTERS = 300
/** How long output may still come after the command itself ended. */
const LAST_OUTPUT_MS = 1_000

/** How one run of the command went. */
export type UntilCheck =
  | { kind: 'passed' }
  /** `code` is absent for a run that was ended at the time limit. */
  | { kind: 'failed'; code?: number; output: string }
  /** The shell found no such command, so there is nothing to work towards. */
  | { kind: 'missing'; output: string }

export interface UntilHost {
  /**
   * How the chat stands, once what is under way beside a turn has ended. `rests`: its agent
   * has finished and nothing waits to go to it. `busy`: a turn runs, whose end asks again.
   * `held`: messages wait there that go only once the user sends again.
   */
  stands(threadId: string): Promise<'rests' | 'busy' | 'held'>
  /** Runs the command in the chat's folder; ends it when `signal` says so. */
  run(threadId: string, command: string, signal: AbortSignal): Promise<UntilCheck>
  /** Sends the chat's agent a prompt, as the user would; `signal` takes back one on its way. */
  prompt(threadId: string, text: string, signal: AbortSignal): Promise<void>
  /** Puts a line of the app's own into the chat. */
  say(threadId: string, text: string): void
  changed(threadId: string, until: ThreadUntil | null): void
  /** What runs, for the next start of the app (`endedByRestart`). A full disk is not thrown. */
  keep(runs: Array<{ threadId: string; command: string }>): void
  log(message: string): void
  now(): number
}

type Run = {
  deviceId?: string | undefined
  command: string
  rounds: number
  round: number
  phase: ThreadUntil['phase']
  since: number
  /** Ends the check under way. */
  check?: AbortController | undefined
  /** Takes back the prompt under way: until its turn starts nobody sees it in the chat. */
  prompt?: AbortController | undefined
}

export class UntilRuns {
  #host: UntilHost
  #runs = new Map<string, Run>()
  /** One command at a time across the app: a test suite takes the whole computer. */
  #lane: Promise<void> = Promise.resolve()
  #disposed = false

  constructor(host: UntilHost) {
    this.#host = host
  }

  view(threadId: string): ThreadUntil | null {
    const run = this.#runs.get(threadId)
    if (!run) return null
    const { command, rounds, round, phase, since } = run
    return { command, rounds, round, phase, since }
  }

  /** Works towards `command` from now on, in place of what the chat worked towards. */
  set(threadId: string, command: string, rounds = UNTIL_ROUNDS, deviceId?: string): ThreadUntil {
    const before = this.#runs.get(threadId)
    before?.check?.abort()
    before?.prompt?.abort()
    const run: Run = {
      deviceId,
      command,
      rounds,
      round: 0,
      phase: 'working',
      since: this.#host.now(),
    }
    this.#runs.set(threadId, run)
    this.#keep()
    this.#host.changed(threadId, this.view(threadId))
    this.#go(threadId, run)
    return this.view(threadId)!
  }

  stop(threadId: string): void {
    this.#end(threadId)
  }

  ownedBy(deviceId: string): string[] {
    return [...this.#runs].filter(([, run]) => run.deviceId === deviceId).map(([id]) => id)
  }

  stopAll(): void {
    for (const threadId of this.#runs.keys()) this.#end(threadId)
  }

  /** The app is closing: the next start says that these ended. */
  dispose(): void {
    this.#disposed = true
    for (const run of this.#runs.values()) run.check?.abort()
    this.#runs.clear()
  }

  /** The chat's agent works again: what a check under way finds is out of date. */
  turnStarted(threadId: string): void {
    const run = this.#runs.get(threadId)
    if (!run) return
    run.check?.abort()
    run.check = undefined
    run.prompt = undefined
    this.#phase(threadId, run, 'working')
  }

  /** `well`: the turn ended by itself, neither stopped nor failed. */
  turnEnded(threadId: string, well: boolean): void {
    const run = this.#runs.get(threadId)
    if (!run) return
    if (well) this.#go(threadId, run)
    else this.pause(threadId)
  }

  /** Goes on after the chat's next turn that ends well, as after a Stop. */
  pause(threadId: string): void {
    const run = this.#runs.get(threadId)
    if (!run) return
    run.check?.abort()
    run.check = undefined
    this.#phase(threadId, run, 'paused')
  }

  /** Nobody waits for what `#next` does, so what it cannot do is logged here. */
  #go(threadId: string, run: Run): void {
    const next = this.#next(threadId, run)
    const { check } = run
    next.catch((error: unknown) => {
      this.#host.log(`Could not go on with “${run.command}”: ${textOf(error)}`)
      // It waits for the chat's next turn, rather than seem to check for good.
      if (this.#runs.get(threadId) === run && check && run.check === check) this.pause(threadId)
    })
  }

  /** Runs the command if the chat is at rest, and sends its agent on while it fails. */
  async #next(threadId: string, run: Run): Promise<void> {
    const check = new AbortController()
    run.check?.abort()
    run.check = check
    const over = () => check.signal.aborted || this.#runs.get(threadId) !== run
    const stands = await this.#host.stands(threadId)
    if (over()) return
    if (stands !== 'rests') {
      run.check = undefined
      // The turn that runs asks again as it ends. Nothing does while the queue is held.
      if (stands === 'held') this.#phase(threadId, run, 'paused')
      return
    }
    this.#phase(threadId, run, 'checking')
    let result: UntilCheck
    try {
      result = await this.#inTurn(async () =>
        over() ? { kind: 'passed' } : this.#host.run(threadId, run.command, check.signal),
      )
    } catch (error) {
      if (!over()) this.#end(threadId, `“${run.command}” could not run. ${textOf(error)}`)
      return
    }
    if (over()) return
    if (result.kind === 'passed') return this.#end(threadId, passedText(run))
    if (result.kind === 'missing')
      return this.#end(threadId, `“${run.command}” could not run. ${oneLine(result.output)}`)
    if (run.round >= run.rounds) return this.#end(threadId, spentText(run))
    // A message of the user's that came meanwhile goes first; its turn's end asks again.
    const now = await this.#host.stands(threadId)
    if (over()) return
    run.check = undefined
    if (now !== 'rests') return this.#phase(threadId, run, now === 'held' ? 'paused' : 'working')
    this.#phase(threadId, run, 'working', run.round + 1)
    const prompt = new AbortController()
    run.prompt = prompt
    try {
      await this.#host.prompt(threadId, untilPrompt(run, result), prompt.signal)
    } catch (error) {
      // Stopped while it was on its way, or the agent could not start: it waits for the user.
      if (this.#runs.get(threadId) !== run || this.#disposed) return
      this.pause(threadId)
      this.#host.say(threadId, `“${run.command}” still fails. ${textOf(error)}`)
    }
  }

  async #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const before = this.#lane
    let done!: () => void
    this.#lane = new Promise((resolve) => (done = resolve))
    try {
      await before
      return await work()
    } finally {
      done()
    }
  }

  #phase(threadId: string, run: Run, phase: Run['phase'], round = run.round): void {
    if (run.phase === phase && run.round === round) return
    run.phase = phase
    run.round = round
    run.since = this.#host.now()
    this.#host.changed(threadId, this.view(threadId))
  }

  #end(threadId: string, said?: string): void {
    const run = this.#runs.get(threadId)
    if (!run) return
    run.check?.abort()
    run.prompt?.abort()
    this.#runs.delete(threadId)
    this.#keep()
    this.#host.changed(threadId, null)
    if (said) this.#host.say(threadId, said.trim())
  }

  #keep(): void {
    this.#host.keep([...this.#runs].map(([threadId, { command }]) => ({ threadId, command })))
  }
}

const times = (rounds: number) => (rounds === 1 ? '1 round' : `${rounds} rounds`)

const passedText = ({ command, round }: Run) =>
  round === 0 ? `“${command}” passes.` : `“${command}” passes after ${times(round)}.`

const spentText = ({ command, rounds }: Run) =>
  `Stopped after ${times(rounds)}. “${command}” still fails.`

/** What a chat says at the next start of the app of what it worked towards. */
export const endedByRestart = (command: string) =>
  `The app closed before “${command}” passed. Work on it has ended.`

/** What the agent is sent when the command failed. */
export function untilPrompt(
  { command, round, rounds }: Pick<Run, 'command' | 'round' | 'rounds'>,
  { code, output }: Pick<Extract<UntilCheck, { kind: 'failed' }>, 'code' | 'output'>,
): string {
  const how =
    code === undefined
      ? `did not end within ${UNTIL_CHECK_LIMIT_MS / 60_000} minutes`
      : `fails with exit code ${code}`
  const tail = outputTail(output)
  // One more tick than the output has in a row, so nothing in it ends the block.
  const longest = Math.max(2, ...[...tail.matchAll(/`+/g)].map(([ticks]) => ticks.length))
  const fence = '`'.repeat(longest + 1)
  return [
    `This command ${how}:\n\n    ${command}`,
    'Find the cause and fix it. Do not change what the command checks just to make it pass. ' +
      `It runs again by itself when you have finished (${round} of ${rounds}).`,
    tail ? `The end of its output:\n\n${fence}text\n${tail}\n${fence}` : 'It printed nothing.',
  ].join('\n\n')
}

// oxlint-disable-next-line no-control-regex -- Terminal colours and links start with ESC.
const ESCAPES = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g

/**
 * The end of what a command printed, as an agent should read it: colours out, a line that a
 * progress bar wrote over as it last stood, whole lines and each cut to a readable length.
 */
export function outputTail(raw: string): string {
  const lines = raw
    .replace(ESCAPES, '')
    .split(/\r*\n/)
    .map((line) => line.slice(line.lastIndexOf('\r') + 1).trimEnd())
    .map((line) =>
      line.length > LINE_CHARACTERS ? `${sliceCodeUnits(line, LINE_CHARACTERS - 1)}…` : line,
    )
  while (lines.length && !lines.at(-1)) lines.pop()
  const picked = lines.slice(-TAIL_LINES)
  let size = picked.reduce((sum, line) => sum + line.length + 1, 0)
  while (picked.length > 1 && size > TAIL_CHARACTERS) size -= picked.shift()!.length + 1
  while (picked.length && !picked[0]) picked.shift()
  return picked.join('\n')
}

/** The program a command line starts, as its shell reads it: past the variables a POSIX shell
    sets for it (`CI=1 vitest`); cmd ends the name at a slash and at an equals sign. */
const programOf = (command: string, windows: boolean) =>
  windows
    ? /^[^\s,;=&|<>()'"^/]+/.exec(command.trim())?.[0]
    : /^(?:\w+=\S*\s+)*([^\s;&|<>()'"]+)/.exec(command.trim())?.[1]

/**
 * Whether the shell found no such command. A shell says so with an exit code (`cmd /c` answers
 * 1, as any failing command does), but a script that calls a missing program hands the same code
 * on, and that is for the agent to put right. So the program itself has to be missing, and what
 * was printed be no more than the shell's word about it: in the language of the computer, with
 * the name in it (cmd puts it in quotes).
 */
export function commandMissing(
  command: string,
  code: number | null,
  output: string,
  {
    cwd = process.cwd(),
    platform = process.platform,
    found = (name: string) =>
      /[\\/]/.test(name)
        ? existsSync(path.resolve(cwd, name))
        : locateCommandSync(name, terminalEnvironment()) !== undefined,
  }: { cwd?: string; platform?: NodeJS.Platform; found?: (name: string) => boolean } = {},
): boolean {
  const windows = platform === 'win32'
  if (windows ? code !== 1 && code !== 9009 : code !== 127) return false
  const name = programOf(command, windows)
  if (!name || output.trim().split('\n').length > 3) return false
  const named = windows ? [`'${name}'`, `"${name}"`] : [name]
  return named.some((word) => output.includes(word)) && !found(name)
}

/** Runs a command to its end in a shell, as the in-app terminal would. */
export function runUntilCheck(
  command: string,
  cwd: string,
  signal: AbortSignal,
  limitMs = UNTIL_CHECK_LIMIT_MS,
): Promise<UntilCheck> {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32'
    const child = spawnOwned(
      platformShell(),
      // One command line, wrapped once for cmd /s /c, as TerminalManager.run has it.
      windows ? ['/d', '/s', '/v:off', '/c', `"${command}"`] : ['-c', command],
      {
        cwd,
        // Watchers and colours are for a person at a terminal; nobody sits at this one.
        env: { ...terminalEnvironment(), CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: windows,
      },
    )
    let output = ''
    let late = false
    let settled = false
    const take = (chunk: string) => {
      output += chunk
      if (output.length > KEEP_CHARACTERS * 2) output = output.slice(-KEEP_CHARACTERS)
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8')
      stream?.on('data', take)
    }
    const stop = () => void killTree(child).catch(() => undefined)
    const limit = setTimeout(() => {
      late = true
      stop()
    }, limitMs)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    const settle = (done: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(limit)
      signal.removeEventListener('abort', stop)
      done()
    }
    const ended = (code: number | null) =>
      settle(() => {
        if (late) resolve({ kind: 'failed', output })
        else if (code === 0) resolve({ kind: 'passed' })
        else if (commandMissing(command, code, output, { cwd }))
          resolve({ kind: 'missing', output })
        else resolve({ kind: 'failed', code: code ?? 1, output })
      })
    child.once('error', (error) => settle(() => reject(error)))
    child.once('close', ended)
    // Something it left running may hold its output open for good.
    child.once('exit', (code) => setTimeout(() => ended(code), LAST_OUTPUT_MS).unref())
  })
}

const oneLine = (output: string) => outputTail(output).replace(/\s*\n\s*/g, ' ')

const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
