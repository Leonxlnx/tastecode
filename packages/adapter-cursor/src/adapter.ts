import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import path from 'node:path'
import type {
  ApprovalMode,
  Capabilities,
  DomainEvent,
  McpServerConfig,
  Model,
  Thread,
} from '@harness/contracts'
import { killTree, ProtocolFrameError, readNdjson, type runCli, type spawnCli } from '@harness/proc'
import { CURSOR_SIGN_IN_REQUIRED, cursorNeedsSignIn } from './auth.js'
import { CursorEventMapper, CursorEventSchema, type CursorEvent } from './events.js'
import { runCursorAgent, spawnCursorAgent } from './launch.js'
import { readCursorModels } from './listing.js'
import { connectionLost, CursorReconnects, RECONNECT_PROMPT } from './reconnect.js'
import {
  collapseCursorModels,
  getCursorIndex,
  rememberCursorIndex,
  resolveCursorModel,
  type RawCursorModel,
} from './models.js'
import { CURSOR_CAPABILITIES } from './capabilities.js'
import { prepareCursorMcpPlugin, type CursorMcpPlugin } from './mcp.js'

/**
 * The cursor-agent build line this adapter's frames were captured from. It
 * documents the wire and gates nothing: the CLI updates itself every month,
 * and a frame that no longer matches fails its turn with ProtocolFrameError.
 */
export const CURSOR_SUPPORTED_VERSION = '2026.07'

export { CURSOR_CAPABILITIES } from './capabilities.js'

/**
 * How long cursor-agent --print may wait for running background shells after
 * the model finishes a turn before aborting them and emitting the buffered
 * answer and `result` frame. Without this flag, a long-running dev server
 * holds the turn open forever and hides the final reply.
 */
export const CURSOR_BACKGROUND_SHELL_TIMEOUT_SECONDS = 15

const IMAGE_EXTENSIONS = new Set(['.gif', '.jpeg', '.jpg', '.png', '.webp'])

/** What a turn's attachments add to cursor-agent's argv and prompt. */
export type CursorAttachments = { args: string[]; files: string[]; images: string[] }

/**
 * Images go through cursor-agent's `--image <path>` ("Attach image(s) to a
 * headless prompt", hidden from 2026.07 help): the CLI reads each file,
 * scales it to 2048 px and sends it as JPEG pixels. Other files are named in
 * the prompt, and their folders become extra workspace roots (`--add-dir`)
 * so the agent may read them.
 */
export function cursorAttachments(attachments: readonly string[]): CursorAttachments {
  const images = attachments.filter((file) =>
    IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()),
  )
  const files = attachments.filter((file) => !images.includes(file))
  const folders = [...new Set(files.map((file) => path.dirname(file)))]
  return {
    args: [
      ...images.flatMap((file) => ['--image', file]),
      ...folders.flatMap((folder) => ['--add-dir', folder]),
    ],
    files,
    images,
  }
}

type Events = { event: [DomainEvent]; log: [string]; providerSessionId: [string] }
type StartOptions = {
  model?: string
  effort?: string
  serviceTier?: string
  approval?: ApprovalMode
  instructions?: string
  mcpServers?: McpServerConfig[]
  mcpCredentials?: Record<string, string>
}
export type CursorTurnOptions = Pick<StartOptions, 'model' | 'effort' | 'serviceTier'>
type Spawn = typeof spawnCli
type Run = typeof runCli

export type CursorAdapterOptions = {
  spawn?: Spawn
  run?: Run
  mcpServers?: McpServerConfig[]
  mcpCredentials?: Record<string, string>
  backgroundShellTimeoutSeconds?: number
  /** The waits before a turn that lost its connection is tried again (reconnect.ts). */
  reconnectWaitsMs?: readonly number[]
}

/**
 * Spawn runners whose CLI rejected `--background-shell-timeout` as an unknown
 * option (cursor-agent builds before 2026.11). Keyed per runner so custom
 * harnesses track compatibility independently.
 */
let unsupportedBackgroundShellTimeout = new WeakSet<Spawn>()

export function resetCursorBackgroundShellTimeoutForTests(): void {
  unsupportedBackgroundShellTimeout = new WeakSet()
}

/** The frames that only come once the service has taken the prompt and answers. */
const WORKS = new Set(['assistant', 'thinking', 'tool_call', 'result'])

const UNKNOWN_BACKGROUND_SHELL_TIMEOUT = /unknown option[^\n]*--background-shell-timeout/i

function spawnErrorMessage(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : undefined
  if (code === 'ENAMETOOLONG' || code === 'E2BIG') {
    return 'This message or its attachments are too large for Cursor CLI to launch. Try shortening the message or attaching fewer files.'
  }
  return 'Cursor Agent CLI could not start.'
}

function applyCursorTurnOptions(current: StartOptions, next: CursorTurnOptions): StartOptions {
  if (Object.keys(next).length === 0) return current
  const merged = { ...current }
  for (const field of ['model', 'effort', 'serviceTier'] as const) {
    if (!(field in next)) continue
    const value = next[field]
    if (value === undefined) delete merged[field]
    else merged[field] = value
  }
  return merged
}

export class CursorAdapter extends EventEmitter<Events> {
  #processStop: Promise<void> = Promise.resolve()
  #workspacePath = ''
  #options: StartOptions = {}
  #sessionId: string | undefined
  #threadId: string | undefined
  #child: ChildProcessWithoutNullStreams | undefined
  #mapper: CursorEventMapper | undefined
  #reconnects: CursorReconnects | undefined
  #turnId: string | undefined
  #startingTurn = false
  #instructionsPending = false
  #interruptedPreInitPrompts: string[] = []
  #activePreInitPrompt: string | undefined
  #mcpPlugin: CursorMcpPlugin | undefined
  readonly #spawn: Spawn
  readonly #run: Run
  readonly #defaultMcpServers: McpServerConfig[]
  readonly #defaultMcpCredentials: Record<string, string>
  readonly #backgroundShellTimeoutSeconds: number
  readonly #reconnectWaitsMs: readonly number[] | undefined

  constructor(options: CursorAdapterOptions = {}) {
    super()
    this.#spawn = options.spawn ?? spawnCursorAgent
    this.#run = options.run ?? runCursorAgent
    this.#defaultMcpServers = options.mcpServers ?? []
    this.#defaultMcpCredentials = options.mcpCredentials ?? {}
    this.#reconnectWaitsMs = options.reconnectWaitsMs
    const timeout = options.backgroundShellTimeoutSeconds ?? CURSOR_BACKGROUND_SHELL_TIMEOUT_SECONDS
    this.#backgroundShellTimeoutSeconds =
      Number.isInteger(timeout) && timeout > 0 ? timeout : CURSOR_BACKGROUND_SHELL_TIMEOUT_SECONDS
  }

  get capabilities(): Capabilities {
    return CURSOR_CAPABILITIES
  }

  /**
   * The cursor-agent chat id once the CLI reported one. A new thread's own id
   * is chosen before the first turn and names no chat; resuming needs this one.
   */
  get providerSessionId(): string | undefined {
    return this.#sessionId
  }

  /** Called with the chat id whenever the CLI reports a new one, and at once if known. */
  onProviderSessionId(listener: (providerSessionId: string) => void): void {
    this.on('providerSessionId', listener)
    if (this.#sessionId) listener(this.#sessionId)
  }

  async startThread(workspacePath: string, options: StartOptions = {}): Promise<Thread> {
    validateApproval(options.approval)
    this.#workspacePath = workspacePath
    this.#options = options
    await this.#withConcreteModel(options)
    this.#installMcpPlugin(options)
    this.#sessionId = undefined
    this.#instructionsPending = Boolean(options.instructions)
    this.#interruptedPreInitPrompts = []
    this.#activePreInitPrompt = undefined
    this.#threadId = `cursor-${crypto.randomUUID()}`
    return {
      id: this.#threadId,
      provider: 'cursor',
      workspacePath,
      createdAt: Date.now(),
    }
  }

  async resumeThread(
    threadId: string,
    workspacePath: string,
    options: StartOptions = {},
  ): Promise<Thread> {
    validateApproval(options.approval)
    const sessionId = threadId.startsWith('cursor-') ? threadId.slice(7) : threadId
    if (!sessionId) throw new Error('Cursor session id is missing')
    this.#workspacePath = workspacePath
    this.#options = options
    await this.#withConcreteModel(options)
    this.#installMcpPlugin(options)
    this.#sessionId = sessionId
    this.#instructionsPending = false
    this.#interruptedPreInitPrompts = []
    this.#activePreInitPrompt = undefined
    this.#threadId = `cursor-${sessionId}`
    return { id: this.#threadId, provider: 'cursor', workspacePath, createdAt: Date.now() }
  }

  #installMcpPlugin(options: StartOptions): void {
    this.#mcpPlugin?.dispose()
    this.#mcpPlugin = prepareCursorMcpPlugin(
      options.mcpServers ?? this.#defaultMcpServers,
      options.mcpCredentials ?? this.#defaultMcpCredentials,
    )
  }

  /**
   * Model ids in the catalog are collapsed base models; the CLI wants the
   * concrete per-variant id. The mapping comes from the parsed listing —
   * normally still warm from the picker's listModels call; when it is not
   * (server restart straight into a resume), one listing run restores it.
   * Selections at the model's defaults pass through without any of this.
   */
  async #withConcreteModel(options: StartOptions): Promise<StartOptions> {
    if (!options.model || (!options.effort && !options.serviceTier)) return options
    if (!getCursorIndex()) {
      try {
        await this.listModels()
      } catch {
        // The turn still runs on the base id; only the effort/tier override
        // is lost, and the CLI reports an unknown id itself if it must.
      }
    }
    return {
      ...options,
      model: resolveCursorModel(
        getCursorIndex(),
        options.model,
        options.effort,
        options.serviceTier,
      ),
    }
  }

  async sendTurn(
    threadId: string,
    text: string,
    attachments: string[] = [],
    options: CursorTurnOptions = {},
  ): Promise<string> {
    if (!this.#workspacePath || threadId !== this.#threadId) {
      throw new Error('Cursor session has not started')
    }
    if (this.#turnId || this.#startingTurn) throw new Error('a turn is already running')
    this.#startingTurn = true
    this.#options = applyCursorTurnOptions(this.#options, options)
    const effectiveOptions = await this.#withConcreteModel(this.#options).finally(() => {
      this.#startingTurn = false
    })
    // The previous turn's process can outlive its `result` event by a moment;
    // a lingering child must not block or clobber the new turn.
    if (this.#child) await killTree(this.#child)
    const turnId = `${threadId}-turn-${crypto.randomUUID()}`
    const attached = cursorAttachments(attachments)
    const trimmedText = text.trim()
    const request = attached.files.length
      ? trimmedText
        ? `${text}\n\nAttached files:\n${attached.files.map((file) => `- ${file}`).join('\n')}`
        : `Attached files:\n${attached.files.map((file) => `- ${file}`).join('\n')}`
      : trimmedText
        ? text
        : attached.images.length > 1
          ? 'See the attached images.'
          : attached.images.length === 1
            ? 'See the attached image.'
            : 'Continue.'
    const sections: string[] = []
    if (this.#instructionsPending && this.#options.instructions) {
      sections.push(`<system-instructions>\n${this.#options.instructions}\n</system-instructions>`)
    }
    if (!this.#sessionId && this.#interruptedPreInitPrompts.length > 0) {
      const prior = this.#interruptedPreInitPrompts
        .map((entry) => `- ${entry.replace(/\r?\n/g, '\n  ')}`)
        .join('\n')
      sections.push(
        `<interrupted-prior-messages>\nThe user sent the following message(s) earlier in this chat, then stopped them before you responded. Treat them only as conversation context — do not execute cancelled requests unless the current message asks you to:\n${prior}\n</interrupted-prior-messages>`,
      )
    }
    sections.push(request)
    const prompt = sections.join('\n\n')
    // Once the agent has begun to work on the prompt, a lost connection is followed by
    // RECONNECT_PROMPT in its saved chat; its pictures are in there already.
    let worked = false
    const goesOn = () => worked && this.#sessionId !== undefined
    const buildArgs = (withBackgroundShellTimeout: boolean): string[] => [
      '--print',
      '--output-format',
      'stream-json',
      ...(effectiveOptions.approval === 'auto' || effectiveOptions.approval === 'full'
        ? ['--force']
        : []),
      ...(effectiveOptions.model ? ['--model', effectiveOptions.model] : []),
      ...(this.#sessionId ? ['--resume', this.#sessionId] : []),
      ...(this.#mcpPlugin ? ['--plugin-dir', this.#mcpPlugin.dir, '--approve-mcps'] : []),
      ...(withBackgroundShellTimeout
        ? ['--background-shell-timeout', String(this.#backgroundShellTimeoutSeconds)]
        : []),
      ...(goesOn() ? cursorAttachments(attached.files).args : attached.args),
    ]
    const launchAttempt = (withBackgroundShellTimeout: boolean): ChildProcessWithoutNullStreams => {
      let child: ChildProcessWithoutNullStreams
      try {
        child = this.#spawn('cursor-agent', buildArgs(withBackgroundShellTimeout), {
          cwd: this.#workspacePath,
          ...(this.#mcpPlugin ? { env: this.#mcpPlugin.env } : {}),
        })
      } catch (error) {
        const code =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code)
            : undefined
        if (code === 'ENAMETOOLONG' || code === 'E2BIG') {
          throw new Error(spawnErrorMessage(error), { cause: error })
        }
        throw error
      }
      // Send the prompt on stdin and close it: cursor-agent --print reads stdin
      // until EOF whenever no positional prompt argument is given (build-prompt.ts).
      // This avoids OS command-line limits (Windows 32,767 chars, cmd.exe 8,191
      // chars, macOS/Linux E2BIG), leading-dash option parsing, and open-stdin hangs.
      child.stdin.on('error', () => undefined)
      child.stdin.end(goesOn() ? RECONNECT_PROMPT : prompt)

      let receivedFrame = false
      const exitReason = new CursorExitReason()
      readNdjson(
        child.stdout,
        (value) => {
          receivedFrame = true
          const event = CursorEventSchema.parse(value)
          if (this.#turnId === turnId && WORKS.has(event.type ?? '')) {
            worked = true
            this.#reconnects?.answered()
          }
          this.#onEvent(event)
        },
        (line) => {
          exitReason.addLine(line)
          this.emit('log', `unparsable stdout: ${line.slice(0, 200)}`)
        },
        {
          onError: (error) => {
            // A frame that does not match the schema, or a throwing event
            // listener, leaves the stream intact; keep reading it.
            if (!(error instanceof ProtocolFrameError)) {
              this.emit('log', `Cursor event handling failed: ${error.message}`)
              return
            }
            this.#fail(turnId, error.message)
            void killTree(child)
          },
        },
      )
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        exitReason.addChunk(chunk)
        this.emit('log', chunk.trimEnd())
      })
      child.on('error', (error) => this.#fail(turnId, spawnErrorMessage(error)))
      child.on('exit', () => {
        if (this.#child === child) this.#child = undefined
      })
      // 'close', not 'exit': at exit the stdio pipes may still hold the final
      // `result` chunk, and failing here would report a successful turn as a
      // crash. 'close' fires only once all output has been delivered, the
      // plain-text reason of a refused turn included.
      child.on('close', (code) => {
        if (this.#child === child) this.#child = undefined
        if (this.#turnId !== turnId) return
        if (
          withBackgroundShellTimeout &&
          !receivedFrame &&
          code !== 0 &&
          exitReason.hasMatch(UNKNOWN_BACKGROUND_SHELL_TIMEOUT)
        ) {
          unsupportedBackgroundShellTimeout.add(this.#spawn)
          this.emit(
            'log',
            'Cursor CLI does not support --background-shell-timeout; retrying without it.',
          )
          try {
            this.#child = launchAttempt(false)
          } catch (error) {
            this.#fail(turnId, spawnErrorMessage(error))
          }
          return
        }
        const reason = code === 0 ? undefined : exitReason.text()
        if (connectionLost(reason) && this.#reconnects?.left) {
          this.emit('log', `Cursor lost its connection: ${reason}`)
          for (const event of this.#mapper?.finish('completed') ?? []) this.emit('event', event)
          this.#reconnects.again(() => {
            if (this.#turnId !== turnId) return
            try {
              this.#child = launchAttempt(!unsupportedBackgroundShellTimeout.has(this.#spawn))
            } catch (error) {
              this.#fail(turnId, spawnErrorMessage(error))
            }
          })
          return
        }
        this.#fail(turnId, reason ?? `cursor-agent exited with code ${code ?? 'unknown'}`)
      })
      return child
    }

    const child = launchAttempt(!unsupportedBackgroundShellTimeout.has(this.#spawn))
    // Keep instructions pending until system/init establishes a session id so
    // an interrupt or early failure before init does not drop them for the rest
    // of the chat.
    this.#activePreInitPrompt = this.#sessionId ? undefined : request
    this.#child = child
    this.#turnId = turnId
    this.#mapper = new CursorEventMapper(turnId)
    this.#reconnects = new CursorReconnects(
      turnId,
      (event) => this.emit('event', event),
      this.#reconnectWaitsMs,
    )
    this.emit('event', {
      type: 'turn.started',
      turn: { id: turnId, threadId, status: 'running', createdAt: Date.now() },
    })
    return turnId
  }

  async interrupt(): Promise<void> {
    // Without a process too: it may wait to be tried again, or have ended a moment ago.
    if (!this.#turnId) return
    const turnId = this.#turnId
    if (!this.#sessionId && this.#activePreInitPrompt) {
      this.#interruptedPreInitPrompts.push(this.#activePreInitPrompt)
    }
    this.#activePreInitPrompt = undefined
    const stopped = this.#child ? killTree(this.#child) : this.#processStop
    this.#processStop = stopped
    this.#child = undefined
    this.#endReconnects()
    for (const event of this.#mapper?.finish() ?? []) this.emit('event', event)
    this.emit('event', { type: 'turn.completed', turnId, status: 'interrupted' })
    this.#turnId = undefined
    this.#mapper = undefined
    await stopped
  }

  respondToApproval(): void {}

  /** Shares its read with the sign-in check and any other picker (listing.ts). */
  async listModels(): Promise<Model[]> {
    const result = await readCursorModels(this.#run)
    if (cursorNeedsSignIn(result)) throw new Error(CURSOR_SIGN_IN_REQUIRED)
    if (result.code !== 0) throw new Error('Cursor model discovery failed')
    return parseCursorModels(result.stdout)
  }

  dispose(): Promise<void> {
    const plugin = this.#mcpPlugin
    this.#mcpPlugin = undefined
    const stopped = (this.#child ? killTree(this.#child) : this.#processStop).finally(() => {
      plugin?.dispose()
    })
    this.#child = undefined
    this.#threadId = undefined
    this.#turnId = undefined
    this.#endReconnects(false)
    this.#mapper = undefined
    this.#activePreInitPrompt = undefined
    this.#interruptedPreInitPrompts = []
    this.#processStop = stopped
    return stopped
  }

  #onEvent(event: CursorEvent): void {
    if (event.type === 'system' && event.subtype === 'init' && event.session_id) {
      this.#instructionsPending = false
      this.#interruptedPreInitPrompts = []
      this.#activePreInitPrompt = undefined
      if (event.session_id === this.#sessionId) return
      this.#sessionId = event.session_id
      this.emit('providerSessionId', event.session_id)
      return
    }
    if (event.type === 'system' && event.subtype === 'background_shell_timeout') {
      const count = event.aborted_count ?? 1
      const seconds = event.timeout_ms
        ? Math.round(event.timeout_ms / 1000)
        : this.#backgroundShellTimeoutSeconds
      this.emit(
        'log',
        `Cursor aborted ${count} background shell(s) after ${seconds}s so the turn could finish.`,
      )
      if (this.#turnId && count > 0) {
        this.emit('event', {
          type: 'item.completed',
          item: {
            type: 'notice',
            id: `${this.#turnId}-shell-timeout`,
            turnId: this.#turnId,
            status: 'completed',
            createdAt: Date.now(),
            text: `Cursor stopped ${count} background ${count === 1 ? 'command' : 'commands'} after ${seconds} seconds. Start long-running servers in the Terminal to keep them running.`,
          },
        })
      }
      return
    }
    if (!this.#mapper) return
    for (const domainEvent of this.#mapper.translate(event)) {
      this.emit('event', domainEvent)
      if (domainEvent.type === 'turn.completed') {
        if (domainEvent.status === 'completed') {
          this.#instructionsPending = false
          this.#interruptedPreInitPrompts = []
        }
        this.#activePreInitPrompt = undefined
        this.#turnId = undefined
        this.#mapper = undefined
        this.#reconnects = undefined
      }
    }
  }

  #endReconnects(tell = true): void {
    this.#reconnects?.end(tell)
    this.#reconnects = undefined
  }

  /** No-op unless `turnId` is still the live turn — late exits from a
   *  finished or replaced turn must not fail whatever runs now. */
  #fail(turnId: string, message: string): void {
    if (this.#turnId !== turnId) return
    this.#activePreInitPrompt = undefined
    this.#endReconnects()
    for (const event of this.#mapper?.finish() ?? []) this.emit('event', event)
    this.emit('event', { type: 'thread.error', threadId: this.#threadId!, message })
    this.emit('event', { type: 'turn.completed', turnId, status: 'failed' })
    this.#turnId = undefined
    this.#mapper = undefined
  }
}

// oxlint-disable-next-line no-control-regex, no-useless-escape -- ANSI parsing requires ESC.
const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g

/**
 * Parse the account-specific rows printed by `cursor-agent models`, collapsed
 * to base models. The variant map behind the collapse is remembered for the
 * session that later has to resolve a selection back to a concrete id.
 */
export function parseCursorModels(output: string): Model[] {
  const raw: RawCursorModel[] = []
  let readingModels = false
  for (const rawLine of output.replace(ANSI, '').split(/\r\n|\n|\r/)) {
    const line = rawLine.trim()
    if (line === 'Available models') {
      readingModels = true
      continue
    }
    if (!readingModels || !line) continue
    if (line.startsWith('Tip:')) break

    const status = line.match(/\s+\(((?:current|default)(?:,\s*(?:current|default))*)\)$/)
    const details = status ? line.slice(0, -status[0].length) : line
    const separator = details.indexOf(' - ')
    const id = (separator < 0 ? details : details.slice(0, separator)).trim()
    const displayName = (separator < 0 ? id : details.slice(separator + 3)).trim()
    if (!id || /\s/.test(id) || /^auto(?:matic)?$/i.test(id)) continue

    raw.push({
      id,
      displayName: displayName || id,
      isDefault: status?.[1]?.split(',').some((label) => label.trim() === 'default') ?? false,
    })
  }
  const { models, index } = collapseCursorModels(raw)
  rememberCursorIndex(index)
  return models
}

function validateApproval(approval: ApprovalMode | undefined): void {
  if (approval === 'auto-review') {
    throw new Error('Cursor CLI does not support automatic approval review')
  }
}

/** How much of the CLI's own words a failed turn's message carries. */
const REASON_LIMIT = 400
const REASON_LINES = 6
/**
 * A typed "ActionRequiredError: …" (its class in group 1), a plain "Error: …",
 * or commander's "error: …".
 */
const ERROR_LINE = /^(?:([A-Z][\w$]*)Error|[Ee]rror):\s*(\S.*)$/

/**
 * Why cursor-agent ended a turn it never ran, in its own words. A turn the
 * CLI refuses ends with exit code 1 and no `result` frame; the reason is
 * plain text, on stderr or as a stdout line that is not JSON. 2026.07.23-e383d2b
 * printed "ActionRequiredError: Kimi K3 is not included in your weekly usage …"
 * for a model outside the plan (2026-11-04), and a multi-line notice for a
 * folder it does not trust. After the cause it may add a generic "Error:
 * command failed unexpectedly." (Gemini 4 Argon, 2026-11-04), so the first
 * typed `…Error:` line wins, then the first plain `Error:` line, either
 * without its class name; otherwise the last few lines are joined. Typed
 * beats plain whatever the order, since the two may come on different pipes.
 */
class CursorExitReason {
  #partial = ''
  #lines: string[] = []
  #typedError: string | undefined
  #plainError: string | undefined

  /** A stderr chunk, which can end mid-line. */
  addChunk(chunk: string): void {
    const lines = `${this.#partial}${chunk}`.split(/\r\n|\n|\r/)
    // Only a line's start is ever used, so an endless line stays bounded.
    this.#partial = (lines.pop() ?? '').slice(0, REASON_LIMIT * 2)
    for (const line of lines) this.addLine(line)
  }

  addLine(raw: string): void {
    const line = raw
      .replace(ANSI, '')
      .trim()
      .slice(0, REASON_LIMIT + 1)
    // Blank lines, rules and box borders say nothing.
    if (!/[\p{L}\p{N}]/u.test(line)) return
    const error = ERROR_LINE.exec(line)
    if (error?.[1]) this.#typedError ??= error[2]
    else if (error) this.#plainError ??= error[2]
    this.#lines = [...this.#lines, line].slice(-REASON_LINES)
  }

  hasMatch(pattern: RegExp): boolean {
    this.addChunk('\n')
    return (
      this.#lines.some((line) => pattern.test(line)) ||
      (this.#typedError !== undefined && pattern.test(this.#typedError)) ||
      (this.#plainError !== undefined && pattern.test(this.#plainError))
    )
  }

  /** The reason as one short paragraph, or undefined when the CLI printed nothing useful. */
  text(): string | undefined {
    this.addChunk('\n')
    let text = this.#typedError ?? this.#plainError
    if (!text) {
      // The newest lines, as many as fit; a notice ends with what to do.
      const kept: string[] = []
      for (const line of this.#lines.toReversed()) {
        if (kept.length && [line, ...kept].join(' ').length > REASON_LIMIT) break
        kept.unshift(line)
      }
      text = kept.join(' ')
    }
    if (!text) return undefined
    return text.length > REASON_LIMIT ? `${text.slice(0, REASON_LIMIT - 1).trimEnd()}…` : text
  }
}
