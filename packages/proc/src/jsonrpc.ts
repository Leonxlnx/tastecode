import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { z } from 'zod'
import { killTree } from './kill.js'
import { LineBuffer } from './frames.js'
import { patience, type Patience } from './patience.js'

/**
 * Newline-delimited JSON-RPC 2.0 over a child process's stdio.
 *
 * Bidirectional on purpose: agents initiate requests too — Codex asks for
 * command approval, ACP agents ask for permission and for file reads — so this
 * is a peer, not a client.
 *
 * Shared because both protocols framed themselves the same way. The parts that
 * differ between them are method names and payloads, which belong in adapters,
 * not here.
 */

export type JsonRpcId = number | string

export type StdioJsonRpcProcess = Pick<
  ChildProcessWithoutNullStreams,
  'stdin' | 'stdout' | 'stderr' | 'on' | 'exitCode' | 'signalCode' | 'pid' | 'kill'
>

export const JsonRpcValueSchema = z.json()
export type JsonRpcValue = z.infer<typeof JsonRpcValueSchema>

// JSON.parse already establishes JSON compatibility. This schema validates
// only the JSON-RPC envelope instead of walking every payload a second time.
const ParsedJsonValueSchema = z.custom<JsonRpcValue>()
const JsonRpcFrameSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: ParsedJsonValueSchema.optional(),
  result: ParsedJsonValueSchema.optional(),
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
      data: ParsedJsonValueSchema.optional(),
    })
    .optional(),
})
type JsonRpcFrame = z.infer<typeof JsonRpcFrameSchema>

/**
 * The schema's verdict for a frame without an `error`, which is every frame of
 * a stream. Three checks decide it; running the schema over all five keys took
 * a fifth of the time from stdout text to the handler (jsonrpc.bench.ts).
 * Anything this declines goes to the schema, so it only has to be right about
 * what it accepts.
 */
function isPlainFrame(value: JsonRpcValue): value is JsonRpcValue & JsonRpcFrame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { id, method, error } = value
  return (
    error === undefined &&
    (method === undefined || typeof method === 'string') &&
    // JSON.parse reads 1e999 as Infinity, which z.number() refuses.
    (id === undefined || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id)))
  )
}

type JsonRpcResult = JsonRpcValue | undefined

export function parseJsonValue(text: string): JsonRpcValue {
  // SAFETY: JSON.parse can return only JSON primitives, arrays, and objects.
  return JSON.parse(text) as JsonRpcValue
}

export interface JsonRpcResultParser<Result> {
  parse(value: unknown): Result
}

export interface JsonRpcRequestOptions {
  timeoutMs?: number
}

export interface ParsedJsonRpcRequestOptions<Result> extends JsonRpcRequestOptions {
  result: JsonRpcResultParser<Result>
}

type PendingCall = {
  resolve: (value: JsonRpcResult) => void
  reject: (error: Error) => void
  limit?: Patience
}

export type ServerRequestHandler = (
  method: string,
  params: JsonRpcResult,
  respond: (result: JsonRpcValue) => void,
  requestId?: JsonRpcId,
) => void

export class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: JsonRpcValue,
  ) {
    super(message)
    this.name = 'JsonRpcError'
  }
}

export class StdioJsonRpc {
  #child: StdioJsonRpcProcess
  /**
   * Our outbound calls only.
   *
   * The peer numbers its own requests independently and starts at 0, so ids
   * collide across directions. They are never confused because an incoming
   * frame carrying `method` is a request to us, and one without is a reply to
   * us — the id alone is not enough to tell them apart.
   */
  #pending = new Map<JsonRpcId, PendingCall>()
  #nextId = 1
  readonly #buffer: LineBuffer
  #disposed = false
  #termination: Promise<void> | undefined
  #exited = false
  /** Why the transport is finished, so late callers get an answer not a hang. */
  #failure: Error | undefined
  #label: string
  readonly #onProtocolError: ((error: Error) => void) | undefined
  readonly #onFailure: ((error: Error) => void) | undefined

  #onNotification: (method: string, params: JsonRpcResult) => void = () => {}
  #onServerRequest: ServerRequestHandler = (_m, _p, respond) => respond(null)
  #onStderr: (text: string) => void = () => {}

  /** `label` names the process in errors, so a dead child says which one died. */
  constructor(
    child: StdioJsonRpcProcess,
    label = 'agent',
    options: {
      maxFrameBytes?: number
      onProtocolError?: (error: Error) => void
      /** Fires once for an unexpected terminal failure, never for dispose(). */
      onFailure?: (error: Error) => void
    } = {},
  ) {
    this.#child = child
    this.#label = label
    this.#buffer = new LineBuffer(options.maxFrameBytes)
    this.#onProtocolError = options.onProtocolError
    this.#onFailure = options.onFailure
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.#ingest(chunk))
    child.stdout.on('end', () => this.#flush())
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => this.#onStderr(chunk))
    child.on('close', (code) => {
      this.#exited = true
      this.#fail(new Error(`${this.#label} exited (code ${code})`))
    })
    child.on('error', (error) => {
      this.#exited = true
      this.#fail(error)
    })
    // A write after the peer died raises EPIPE as a stream 'error' event;
    // without a listener that crashes the process instead of failing a call.
    child.stdin.on('error', (error) => this.#failInput(error))
  }

  onNotification(handler: (method: string, params: JsonRpcResult) => void): void {
    this.#onNotification = handler
  }

  onServerRequest(handler: ServerRequestHandler): void {
    this.#onServerRequest = handler
  }

  onStderr(handler: (text: string) => void): void {
    this.#onStderr = handler
  }

  request(method: string, params?: unknown, options?: JsonRpcRequestOptions): Promise<JsonRpcResult>
  request<Result>(
    method: string,
    params: unknown,
    options: ParsedJsonRpcRequestOptions<Result>,
  ): Promise<Result>
  request<Result>(
    method: string,
    params: unknown = {},
    options: JsonRpcRequestOptions | ParsedJsonRpcRequestOptions<Result> = {},
  ): Promise<JsonRpcResult | Result> {
    // Also when the process is gone: #write silently drops the frame once the
    // child has exited, so a call made after a crash used to sit pending
    // forever — the session stayed at "Working" with no error and no way out.
    if (this.#failure) return Promise.reject(this.#failure)
    if (this.#disposed) return Promise.reject(new Error('transport disposed'))
    // Existing replies may still drain from stdout after exit, but no new
    // request can reach that process while we wait for its pipes to close.
    if (this.#child.exitCode != null || this.#child.signalCode != null) {
      return Promise.reject(new Error(`${this.#label} has exited`))
    }
    const id = this.#nextId++
    const promise = new Promise<JsonRpcResult>((resolve, reject) => {
      const call: PendingCall = { resolve, reject }
      if (options.timeoutMs !== undefined) {
        call.limit = patience(options.timeoutMs, () => {
          if (this.#pending.delete(id)) {
            reject(new Error(`${this.#label} request timed out: ${method}`))
          }
        })
      }
      this.#pending.set(id, call)
    })
    this.#write({ jsonrpc: '2.0', id, method, params })
    return 'result' in options ? promise.then((value) => options.result.parse(value)) : promise
  }

  notify(method: string, params: unknown = {}): void {
    if (this.#disposed) return
    this.#write({ jsonrpc: '2.0', method, params })
  }

  dispose(): Promise<void> {
    if (this.#termination) return this.#termination
    if (!this.#disposed) {
      this.#disposed = true
      this.#failAll(new Error('transport disposed'))
      this.#buffer.clear()
    }
    // A failed stop stays retryable. Caching the rejection made one slow
    // taskkill permanent: every later dispose, and every caller waiting for
    // this process to go, failed until the app restarted.
    const termination = killTree(this.#child).catch((error: unknown) => {
      if (this.#termination === termination) this.#termination = undefined
      throw error
    })
    this.#termination = termination
    return termination
  }

  #write(message: unknown): void {
    if (
      this.#exited ||
      this.#disposed ||
      this.#failure ||
      this.#child.exitCode != null ||
      this.#child.signalCode != null
    ) {
      return
    }
    if (!this.#child.stdin.writable) {
      this.#failInput(new Error(`${this.#label} input stream is not writable`))
      return
    }
    const frame = JSON.stringify(message) + '\n'
    try {
      this.#child.stdin.write(frame, (error) => {
        if (error) this.#failInput(error)
      })
    } catch (error) {
      this.#failInput(error instanceof Error ? error : new Error(String(error)))
    }
  }

  #failInput(error: Error): void {
    if (!this.#fail(error)) return
    this.#logFailure(`stdin: ${String(error)}`)
    void this.dispose().catch(() => undefined)
  }

  #fail(error: Error): boolean {
    if (this.#failure || this.#disposed) return false
    this.#failure = error
    this.#buffer.clear()
    this.#failAll(error)
    try {
      this.#onFailure?.(error)
    } catch (handlerError) {
      this.#logFailure(`failure handler failed: ${String(handlerError)}`)
    }
    return true
  }

  #logFailure(message: string): void {
    try {
      this.#onStderr(message)
    } catch {
      // A failed observer or logger must never interrupt transport cleanup.
    }
  }

  #ingest(chunk: string): void {
    if (this.#failure || this.#disposed) return
    try {
      this.#buffer.write(chunk, (line) => {
        if (line.trim()) this.#handleLine(line.trim())
      })
    } catch (error) {
      const failure = error instanceof Error ? error : new Error('Provider stream failed')
      if (!this.#fail(failure)) return
      this.#logFailure(failure.message)
      void this.dispose().catch(() => undefined)
      try {
        this.#onProtocolError?.(failure)
      } catch (handlerError) {
        this.#logFailure(`protocol error handler failed: ${String(handlerError)}`)
      }
    }
  }

  /**
   * A peer that exits right after its last write may leave that frame without
   * a newline. Settle it before the close fails every pending call.
   */
  #flush(): void {
    if (this.#failure || this.#disposed) return
    this.#buffer.end((line) => {
      if (line.trim()) this.#handleLine(line.trim())
    })
  }

  #handleLine(line: string): void {
    if (this.#failure || this.#disposed) return
    let parsed: JsonRpcValue
    try {
      parsed = parseJsonValue(line)
    } catch {
      // A non-JSON line means the CLI printed something to stdout that is not
      // protocol traffic. Surfacing it beats silently discarding it, because
      // that is usually a real error message.
      this.#onStderr(`non-JSON on stdout: ${line}`)
      return
    }

    const message = isPlainFrame(parsed) ? parsed : JsonRpcFrameSchema.safeParse(parsed).data
    if (!message) {
      this.#onStderr(`invalid JSON-RPC on stdout: ${line}`)
      return
    }

    const { id, method } = message

    if (id !== undefined && method === undefined) {
      this.#settle(id, message)
      return
    }

    // Handlers cast frames to the shapes the protocol documents, so a frame
    // that is valid JSON but the wrong shape throws a TypeError — and this
    // runs inside a stdout listener, where an escaping throw would take down
    // the whole server, every session, over one agent's bad frame.
    // The peer waits on every request id, so each one gets exactly one reply.
    let responded = false
    try {
      if (id !== undefined && method !== undefined) {
        // A request from the agent — approvals and file access arrive this way.
        this.#onServerRequest(
          method,
          message.params,
          (result) => {
            if (responded) return
            responded = true
            this.#write({ jsonrpc: '2.0', id, result })
          },
          id,
        )
        return
      }

      if (method !== undefined) {
        this.#onNotification(method, message.params)
      }
    } catch (error) {
      // A server-request handler may throw JsonRpcError (for example -32601
      // Method not found) to reply with a structured JSON-RPC error instead of
      // a null result or a generic -32603 crash.
      if (id !== undefined && method !== undefined && !responded && error instanceof JsonRpcError) {
        responded = true
        this.#write({
          jsonrpc: '2.0',
          id,
          error: {
            code: error.code,
            message: error.message,
            ...(error.data !== undefined ? { data: error.data } : {}),
          },
        })
        return
      }
      this.#onStderr(`handler failed for ${method ?? 'response'}: ${String(error)}`)
      // Without a reply the peer blocks on this id and the turn never ends.
      if (id !== undefined && method !== undefined && !responded) {
        responded = true
        const text = error instanceof Error ? error.message : String(error)
        this.#write({ jsonrpc: '2.0', id, error: { code: -32603, message: text } })
      }
    }
  }

  #settle(id: JsonRpcId, message: JsonRpcFrame): void {
    const call = this.#pending.get(id)
    if (!call) return
    this.#pending.delete(id)
    call.limit?.end()

    const { error } = message
    if (error) {
      call.reject(new JsonRpcError(error.code ?? 0, error.message ?? 'unknown error', error.data))
      return
    }
    call.resolve(message.result)
  }

  #failAll(error: Error): void {
    for (const [, call] of this.#pending) {
      call.limit?.end()
      call.reject(error)
    }
    this.#pending.clear()
  }
}
