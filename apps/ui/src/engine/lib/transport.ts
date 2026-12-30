import type { ChannelName, DataOf, MethodName, ParamsOf, Push, ResultOf } from '@harness/contracts'
import { PRODUCT_NAME } from '@harness/contracts/product'
import {
  canCapturePreview,
  cancelPreviewCapture,
  capturePreview,
  reportStartupMilestone,
} from './server-bridge.js'
import { clientCapabilities } from './browser-capability.js'
import { patience } from './patience.js'
import { parseStartupMethodResult } from './transport-startup-validation.js'

type WireError = { message?: string; detail?: string }
type WireResponse = { id: string; result: unknown } | { id: string; error: WireError }
type IncomingFrame = { kind: 'response'; data: WireResponse } | { kind: 'push'; data: Push }
type TransportValidation = typeof import('./transport-validation.js')

export function parseIncomingFrame(raw: string): IncomingFrame | undefined {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }

  // Pushes dominate while an agent streams. Their `channel` key is disjoint
  // from request responses, so do not make every delta fail response parsing
  // before validating the schema it actually uses.
  if (typeof value === 'object' && value !== null && 'channel' in value) {
    const push = parsePushFrame(value)
    return push ? { kind: 'push', data: push } : undefined
  }
  const response = parseResponseFrame(value)
  return response ? { kind: 'response', data: response } : undefined
}

function parsePushFrame(value: object & Record<'channel', unknown>): Push | undefined {
  const frame = value as Record<string, unknown>
  if (
    typeof frame['channel'] !== 'string' ||
    typeof frame['sequence'] !== 'number' ||
    !Number.isFinite(frame['sequence']) ||
    !('data' in frame)
  ) {
    return undefined
  }
  return { channel: frame['channel'], sequence: frame['sequence'], data: frame['data'] }
}

export function parseResponseFrame(value: unknown): WireResponse | undefined {
  if (!isRecord(value) || typeof value['id'] !== 'string') return undefined
  if ('result' in value) return { id: value['id'], result: value['result'] }
  const error = value['error']
  if (!isRecord(error)) return undefined

  const message = error['message']
  const detail = error['detail']
  const legacyError =
    (message === undefined || (typeof message === 'string' && message.length > 0)) &&
    (detail === undefined || (typeof detail === 'string' && detail.length > 0))
  const canonicalError =
    isWireErrorCode(error['code']) &&
    typeof message === 'string' &&
    (detail === undefined || typeof detail === 'string')
  if (!legacyError && !canonicalError) return undefined

  return {
    id: value['id'],
    error: {
      ...(typeof message === 'string' ? { message } : {}),
      ...(typeof detail === 'string' ? { detail } : {}),
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWireErrorCode(value: unknown): boolean {
  return (
    value === 'bad_request' ||
    value === 'forbidden' ||
    value === 'not_found' ||
    value === 'provider_unavailable' ||
    value === 'stale_snapshot' ||
    value === 'internal'
  )
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error('The server returned invalid data.')
}

function closeRejectionError(event?: { code?: number; reason?: string }): Error | undefined {
  if (event?.code !== 1008) return undefined
  if (event.reason === 'Origin not allowed') {
    return new Error(
      'The server rejected this page origin. Open the app at http://127.0.0.1:5183 instead of localhost.',
    )
  }
  if (event.reason === 'Access denied') {
    return new Error('The server denied access to this connection.')
  }
  return undefined
}

/**
 * Client side of the wire protocol.
 *
 * An explicit state machine rather than a bare WebSocket: requests made while
 * disconnected are queued and flushed on reconnect, so the UI never has to know
 * whether the socket happens to be up right now.
 */
export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface Transport {
  readonly state: ConnectionState
  connect(): void
  close(): void
  ensureHealthy(timeoutMs?: number): Promise<void>
  onState(listener: (state: ConnectionState) => void): () => void
  onSequenceGap(listener: (expected: number, received: number) => void): () => void
  /** A request was given up although the connection is there: the server may have done it since. */
  onLostAnswer?(listener: () => void): () => void
  /** Why this window has no server of its own, or undefined once it has one. */
  onMissingServer?(listener: (reason: MissingServer | undefined) => void): () => void
  on<C extends ChannelName>(channel: C, listener: (data: DataOf<C>) => void): () => void
  request<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
    scope?: string,
  ): Promise<ResultOf<M>>
  /**
   * Runs right before a request settles. An owner that holds pushed state back
   * for a frame draws it here, so an answer never overtakes the pushes sent before it.
   */
  beforeAnswer?(listener: () => void): () => void
}

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  /** Ends the wait for its answer; none while one that is sent again waits for the line. */
  stopWaiting?: (() => void) | undefined
  /** How long its answer is waited for, and what giving up does. */
  waitMs: number
  giveUp: () => void
  sent: boolean
  /** The whole request, for one that is sent again when the line went before its answer came. */
  again?: string
  /** Its time runs on while the line is down (`FOR_NOW`). */
  forNow?: boolean
  validating?: boolean
  validationBytes?: number
}

type Queued = { id: string | undefined; payload: string }

export const TRANSPORT_LIMITS = {
  requests: 512,
  queuedBytes: 128 * 1024 * 1024,
  bufferedBytes: 128 * 1024 * 1024,
  validationFrames: 2_048,
  validationBytes: 16 * 1024 * 1024,
  responseValidationBytes: 128 * 1024 * 1024,
  /** To this computer: a server that listens and does not answer yet is busy, and dialling
      anew puts the window at the end of the line. */
  connectTimeoutMs: 60_000,
  /** To another one, which may simply not be there. */
  remoteConnectTimeoutMs: 10_000,
  requestTimeoutMs: 120_000,
  /** A little over the ten minutes the server gives git to write or delete a checkout. */
  checkoutTimeoutMs: 11 * 60_000,
  /** A little over the hour it gives a push that goes on. */
  pushTimeoutMs: 61 * 60_000,
  /** The first read of a chat from another app waits until that app's chats are listed: minutes
      where there are many. */
  importedReadTimeoutMs: 11 * 60_000,
  /** The most runs a group holds, each with a checkout of its own (RUN_GROUP_MAX_RUNS). */
  groupCheckouts: 8,
} as const

/** How many whole checkouts a request waits for; a large repository takes minutes for each. */
function checkoutsWaitedFor(method: MethodName, params: unknown): number {
  switch (method) {
    case 'thread.start': {
      const { isolate, baseRef } = params as ParamsOf<'thread.start'>
      return isolate === true || baseRef !== undefined ? 1 : 0
    }
    case 'workspace.switchBranch':
    case 'pullRequests.checkout':
    case 'thread.discardWorktree':
    case 'runGroups.removeCheckout':
      return 1
    // The server makes them one after another, and a Keep removes them one after another.
    case 'runGroups.start':
      return (params as ParamsOf<'runGroups.start'>).runs.length
    case 'runGroups.keep':
      return TRANSPORT_LIMITS.groupCheckouts
    default:
      return 0
  }
}

/** How long an answer is waited for: a little longer than the server works on it at most, so
    that its answer or its reason still arrives. */
function timeoutOf(method: MethodName, params: unknown): number {
  const work =
    checkoutsWaitedFor(method, params) * TRANSPORT_LIMITS.checkoutTimeoutMs +
    (SLOW_REQUEST_MS[method] ?? 0)
  const imported =
    method === 'thread.history' &&
    (params as ParamsOf<'thread.history'>).threadId.startsWith('external:')
  return Math.max(
    TRANSPORT_LIMITS.requestTimeoutMs,
    imported ? TRANSPORT_LIMITS.importedReadTimeoutMs : 0,
    work,
  )
}

/**
 * A frame this recent proves the socket still delivers, so a focus does not
 * have to ask. Wall-clock time on purpose: it jumps across a sleep, which is
 * when a socket can be left half-dead.
 */
export const HEALTHY_TRAFFIC_MS = 5_000
/**
 * How long the liveness probe may go unanswered, with no other frame either, before a second
 * socket asks the server whether it answers at all. Silence alone says nothing: on a computer
 * whose processor is full the server had no turn for 15 s and more, and replacing its socket
 * then failed every request in flight. A server that really went away closes the socket, which
 * reconnects without this check.
 */
export const HEALTH_CHECK_TIMEOUT_MS = 10_000
/** How long the silent socket has once the server has answered the second one: what was asked on
    it lay there first, so a live one speaks about now, unless a long answer is still coming in. */
export const PROVEN_SILENCE_MS = 10_000

/** The simulator's first setup may install for ten minutes, and a device then boot for three. */
const DEVICE_TIMEOUT_MS = 15 * 60_000
/** An agent may take a quarter of an hour to start on a busy computer before the server says that
    it did not. The chat says meanwhile that it is starting, and Stop ends the wait. */
const AGENT_START_TIMEOUT_MS = 20 * 60_000
/** A little over what an agent's program gets to start and to answer a question. */
const PROGRAM_ASK_TIMEOUT_MS = 6 * 60_000

/**
 * Requests that do something for the person and that the server does once however often they are
 * sent (`once` in the protocol): when the line goes before the answer came, they are sent again
 * on the next one, in their order, and wait for it as long as it takes.
 */
const SENT_AGAIN: ReadonlySet<MethodName> = new Set<MethodName>([
  'thread.start',
  'thread.sendTurn',
  'thread.changeProvider',
  'thread.interrupt',
  'thread.steerQueuedTurn',
  'thread.respondToApproval',
  'thread.respondToUserInput',
  'thread.setApproval',
  'thread.setQuestions',
  'thread.setSettings',
  'projects.add',
  'projects.createChatFolder',
  'attachments.saveImage',
])

/** Of those, the ones that mean this moment: a Stop that could not go for `requestTimeoutMs` would
    end whatever runs once the line is back. Their time counts from when they were asked. */
const FOR_NOW: ReadonlySet<MethodName> = new Set<MethodName>(['thread.interrupt'])

const THIS_COMPUTER = /^wss?:\/\/(127\.|localhost\b|\[::1\])/i

type SlowRequests = { readonly [Method in MethodName]?: number }

/** Requests the server works on for longer than `requestTimeoutMs`, whole checkouts apart. */
const SLOW_REQUEST_MS: SlowRequests = {
  'thread.start': AGENT_START_TIMEOUT_MS,
  'thread.sendTurn': AGENT_START_TIMEOUT_MS,
  'thread.changeProvider': AGENT_START_TIMEOUT_MS,
  // The chat's agent may have to come back first.
  'thread.steerQueuedTurn': AGENT_START_TIMEOUT_MS,
  'thread.setApproval': AGENT_START_TIMEOUT_MS,
  // They start the agent's program to ask it, and say which one did not answer.
  'auth.status': PROGRAM_ASK_TIMEOUT_MS,
  'models.list': PROGRAM_ASK_TIMEOUT_MS,
  'usage.summary': PROGRAM_ASK_TIMEOUT_MS,
  'skills.list': PROGRAM_ASK_TIMEOUT_MS,
  'harnesses.verify': PROGRAM_ASK_TIMEOUT_MS,
  // Git with the person's hooks and network (COMMIT_TIMEOUT_MS and PUSH_TIMEOUT_MS in the
  // server's workspace-git.ts).
  'workspace.commit': TRANSPORT_LIMITS.checkoutTimeoutMs,
  'workspace.commitFiles': TRANSPORT_LIMITS.checkoutTimeoutMs,
  'workspace.push': TRANSPORT_LIMITS.pushTimeoutMs,
  'pullRequests.create': TRANSPORT_LIMITS.checkoutTimeoutMs,
  'simulator.configure': DEVICE_TIMEOUT_MS,
  'simulator.list': DEVICE_TIMEOUT_MS,
  'simulator.open': DEVICE_TIMEOUT_MS,
  'simulator.newOptions': DEVICE_TIMEOUT_MS,
  'simulator.create': DEVICE_TIMEOUT_MS,
  'simulator.shutdown': DEVICE_TIMEOUT_MS,
  // A download of up to ten minutes, then an SDK install of up to twenty.
  'simulator.installAndroid': 45 * 60_000,
}

/**
 * Offered before this window's own protocol, `tastecode.<token>`: a server that
 * does not check windows, such as an older build holding the port, answers with
 * this one. Mirrors instanceProtocol in apps/server/src/server.ts.
 */
const UNCHECKED_PROTOCOL = 'tastecode'
/** How often a window without its own server looks for it again. */
export const REFUSED_SERVER_RETRY_MS = 5_000
/**
 * Why a window whose desktop started its server works without it: another
 * TasteCode's server holds the port (`other-app`), or, after that one went,
 * nothing answers there any more (`gone`): the own server gave up meanwhile.
 */
export type MissingServer = 'other-app' | 'gone'

/**
 * The longest a desktop window waits for the server its app started to listen
 * before it dials anyway. The desktop answers when the server listens or a
 * start attempt ends; this only bounds an answer that never comes.
 */
export const OWN_SERVER_LISTEN_WAIT_MS = 5_000

/** The server may have accepted a transmitted mutation before its reply was lost. */
export class IndeterminateRequestError extends Error {
  override name = 'IndeterminateRequestError'
}

class WebSocketTransport implements Transport {
  #url: string
  /** Names this window's requests across its connections. */
  #window = crypto.randomUUID()
  /** Set when the desktop started this window's server; no other server is used. */
  #ownProtocol: string | undefined
  #missingServer: MissingServer | undefined
  /** Until it settles the first socket is not dialed; see connect(). */
  #serverListening: Promise<unknown> | undefined
  #missingServerListeners = new Set<(reason: MissingServer | undefined) => void>()
  #socket: WebSocket | undefined
  #pending = new Map<string, Pending>()
  /** Ids actually transmitted on the current socket — lost if it drops. */
  #inFlight = new Set<string>()
  #queue: Queued[] = []
  #queuedBytes = 0
  #nextId = 1
  #lastSequence = 0
  #state: ConnectionState = 'closed'
  #closedByUs = false
  #stopConnecting: (() => void) | undefined
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined
  #reconnectDelayMs = 0
  #hasOpened = false
  #healthCheck: Promise<void> | undefined
  /** When the current socket last delivered a frame; 0 until it has. */
  #lastFrameAt = 0
  /** Told when the socket speaks, or is not the socket any more. */
  #heard = new Set<() => void>()
  /** Pushes that came before they could be checked and were too many to keep. */
  #pushesDropped = false
  #validation: TransportValidation | undefined
  #validationLoad: Promise<void> | undefined
  #validationQueue: Array<{ source: WebSocket; channel: string; data: unknown }> = []
  #responses = new Map<string, unknown>()
  #validationBytes = 0
  #responseValidationBytes = 0
  #captures = new Set<string>()

  #stateListeners = new Set<(s: ConnectionState) => void>()
  #sequenceGapListeners = new Set<(expected: number, received: number) => void>()
  #answerListeners = new Set<() => void>()
  #lostAnswerListeners = new Set<() => void>()
  #channelListeners = new Map<string, Set<(data: unknown) => void>>()

  constructor(
    url: string,
    options: {
      ownServerToken?: string | undefined
      /** Settles once the server the desktop started for this window listens. */
      serverListening?: Promise<unknown> | undefined
    } = {},
  ) {
    this.#url = url
    this.#ownProtocol = options.ownServerToken ? `tastecode.${options.ownServerToken}` : undefined
    this.#serverListening = options.serverListening
  }

  onMissingServer(listener: (reason: MissingServer | undefined) => void): () => void {
    this.#missingServerListeners.add(listener)
    return () => this.#missingServerListeners.delete(listener)
  }

  #setMissingServer(reason: MissingServer | undefined): void {
    if (this.#missingServer === reason) return
    this.#missingServer = reason
    for (const listener of this.#missingServerListeners) listener(reason)
  }

  /**
   * Another TasteCode's server holds the port, so this window's own could not
   * start. Nothing is sent to it, and nothing it sends is applied.
   */
  #refuseServer(socket: WebSocket): void {
    this.#socket = undefined
    socket.close()
    this.#rejectInFlight()
    this.#setMissingServer('other-app')
    this.#lookForOwnServerLater()
  }

  /** Slowly, in case the window's own server comes up after all. */
  #lookForOwnServerLater(): void {
    this.#clearReconnectTimer()
    const state = this.#hasOpened ? 'reconnecting' : 'connecting'
    this.#setState(state)
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined
      this.#open(state)
    }, REFUSED_SERVER_RETRY_MS)
  }

  get state(): ConnectionState {
    return this.#state
  }

  connect(): void {
    this.#closedByUs = false
    this.#clearReconnectTimer()
    // React starts the transport from an effect, after the first screen can
    // paint. Fetch the full protocol validators then instead of making their
    // schemas and Zod block evaluation of the launch bundle.
    this.#loadValidation()
    const listening = this.#serverListening
    if (!listening) {
      this.#open('connecting')
      return
    }
    // On Windows Chromium holds a socket dialed before anything listens for
    // ~0.5 s before it retries, which used to delay every desktop start. The
    // open waits in the reconnect timer's slot, so close() and another
    // connect() cancel it like a scheduled reconnect; later opens never wait.
    this.#setState('connecting')
    const open = () => {
      if (this.#reconnectTimer !== timer) return
      this.#serverListening = undefined
      this.#open('connecting')
    }
    const timer = setTimeout(open, OWN_SERVER_LISTEN_WAIT_MS)
    this.#reconnectTimer = timer
    void listening.then(open, open)
  }

  close(): void {
    this.#closedByUs = true
    this.#clearReconnectTimer()
    this.#clearConnectTimer()
    const socket = this.#socket
    this.#socket = undefined
    socket?.close()
    this.#cancelCaptures()
    // This instance is being discarded; nothing will ever flush the queue or
    // answer in-flight calls. A request left pending here kept its caller's
    // await hanging (and the composer stuck on Stop) until a reload.
    for (const pending of this.#pending.values()) {
      pending.stopWaiting?.()
      pending.reject(
        pending.sent
          ? new IndeterminateRequestError(
              'Connection to the server was closed. The operation may have completed.',
            )
          : new Error('Connection to the server was closed.'),
      )
    }
    this.#pending.clear()
    this.#inFlight.clear()
    this.#queue = []
    this.#queuedBytes = 0
    this.#validationQueue = []
    this.#validationBytes = 0
    this.#responseValidationBytes = 0
    this.#setState('closed')
    this.#tellHeard()
  }

  /**
   * Browser sockets can remain OPEN after a laptop wakes even though the TCP
   * connection underneath is gone. Recent traffic, or a cheap loopback request,
   * confirms liveness. One that stays silent is replaced only when the server
   * answers a second socket and not this one, or is not there at all: a server
   * that is only busy answers neither, and its socket still holds every answer.
   */
  ensureHealthy(timeoutMs = HEALTH_CHECK_TIMEOUT_MS): Promise<void> {
    if (this.#closedByUs || this.#state === 'closed' || this.#state === 'connecting') {
      return Promise.resolve()
    }
    if (this.#state === 'reconnecting') {
      if (this.#socket?.readyState !== WebSocket.CONNECTING) this.#scheduleReconnect(true)
      return Promise.resolve()
    }
    if (this.#healthCheck) return this.#healthCheck
    if (Date.now() - this.#lastFrameAt < HEALTHY_TRAFFIC_MS) return Promise.resolve()

    const socket = this.#socket
    const frameBefore = this.#lastFrameAt
    // Any frame, a stream delta or another reply, shows a live socket.
    const silent = () =>
      !this.#closedByUs && this.#socket === socket && this.#lastFrameAt === frameBefore
    void this.request('system.info', {}).catch(() => undefined)
    const checking = this.#silence(silent, (over) => patience(timeoutMs, over))
      .then(() => (silent() ? this.#silence(silent, (over) => this.#askBeside(over)) : undefined))
      .then(() => {
        if (silent()) this.#restartSocket()
      })
      .finally(() => {
        if (this.#healthCheck === checking) this.#healthCheck = undefined
      })
    this.#healthCheck = checking
    return checking
  }

  /** Waits until the socket is no longer silent, or what `wait` starts says that it is over. */
  #silence(silent: () => boolean, wait: (over: () => void) => () => void): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        this.#heard.delete(heard)
        stop()
        resolve()
      }
      const heard = () => {
        if (!silent()) done()
      }
      this.#heard.add(heard)
      const stop = wait(done)
    })
  }

  /**
   * Asks the server on a second socket whether it answers at all, and calls `over` once the
   * silent one is known to be dead: the server spoke here and still not there, or nothing takes
   * the call. While it is busy neither happens, and nothing is given up.
   */
  #askBeside(over: () => void): () => void {
    let stopWaiting: (() => void) | undefined
    const beside = this.#dial()
    const stop = () => {
      beside.onmessage = null
      beside.onclose = null
      stopWaiting?.()
      beside.close()
    }
    beside.onmessage = () => {
      // The server speaks first on a new connection.
      stopWaiting ??= patience(PROVEN_SILENCE_MS, over)
    }
    beside.onclose = () => {
      if (!stopWaiting) over()
    }
    return stop
  }

  #dial(): WebSocket {
    return this.#ownProtocol
      ? new WebSocket(this.#url, [UNCHECKED_PROTOCOL, this.#ownProtocol])
      : new WebSocket(this.#url)
  }

  #tellHeard(): void {
    for (const listener of this.#heard) listener()
  }

  onState(listener: (state: ConnectionState) => void): () => void {
    this.#stateListeners.add(listener)
    return () => this.#stateListeners.delete(listener)
  }

  onSequenceGap(listener: (expected: number, received: number) => void): () => void {
    this.#sequenceGapListeners.add(listener)
    return () => this.#sequenceGapListeners.delete(listener)
  }

  onLostAnswer(listener: () => void): () => void {
    this.#lostAnswerListeners.add(listener)
    return () => this.#lostAnswerListeners.delete(listener)
  }

  /**
   * One request got no answer in time. That alone does not mean the socket is dead, and to
   * replace it fails every other request on it: only one that has gone silent is replaced.
   */
  async #afterLostAnswer(): Promise<void> {
    const socket = this.#socket
    await this.ensureHealthy()
    if (this.#closedByUs || this.#socket !== socket || this.#state !== 'open') return
    for (const listener of this.#lostAnswerListeners) {
      try {
        listener()
      } catch (error) {
        console.error('[transport] lost answer listener failed', error)
      }
    }
  }

  beforeAnswer(listener: () => void): () => void {
    this.#answerListeners.add(listener)
    return () => this.#answerListeners.delete(listener)
  }

  #announceAnswer(): void {
    for (const listener of this.#answerListeners) {
      try {
        listener()
      } catch (error) {
        console.error('[transport] answer listener failed', error)
      }
    }
  }

  on<C extends ChannelName>(channel: C, listener: (data: DataOf<C>) => void): () => void {
    let set = this.#channelListeners.get(channel)
    if (!set) {
      set = new Set()
      this.#channelListeners.set(channel, set)
    }
    const dispatch = listener as (data: unknown) => void
    set.add(dispatch)
    return () => set.delete(dispatch)
  }

  request<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
    scope?: string,
  ): Promise<ResultOf<M>> {
    if (this.#closedByUs) return Promise.reject(new Error('Connection to the server was closed.'))
    if (this.#pending.size >= TRANSPORT_LIMITS.requests) {
      return Promise.reject(
        new Error('Too many requests are waiting for the server. Try again shortly.'),
      )
    }
    const sequence = String(this.#nextId++)
    const id = scope ? `${scope}/${sequence}` : sequence
    const again = SENT_AGAIN.has(method)
    const payload = JSON.stringify(
      again ? { id, method, params, once: `${this.#window}/${id}` } : { id, method, params },
    )
    const promise = new Promise<ResultOf<M>>((resolve, reject) => {
      const finish = (result: ResultOf<M>) => {
        if (!this.#pending.has(id)) return
        this.#removePending(id)
        this.#announceAnswer()
        resolve(result)
      }
      const fail = (error: Error) => {
        this.#removePending(id)
        this.#announceAnswer()
        reject(error)
      }
      const pending: Pending = {
        sent: false,
        waitMs: timeoutOf(method, params),
        giveUp: () => {
          const sent = this.#pending.get(id)?.sent
          this.#removePending(id)
          const message = sent
            ? 'The server did not reply. The operation may have completed; refresh before trying again.'
            : 'The request expired before it could be sent. Try again when connected.'
          this.#announceAnswer()
          reject(sent ? new IndeterminateRequestError(message) : new Error(message))
          if (sent && !this.#closedByUs) void this.#afterLostAnswer()
        },
        ...(again ? { again: payload, forNow: FOR_NOW.has(method) } : {}),
        resolve: (value) => {
          if (method === 'projects.list') reportStartupMilestone('projects-frame-parsed')
          const startupResult = parseStartupMethodResult(method, value)
          if (startupResult !== undefined) {
            if (method === 'projects.list') reportStartupMilestone('projects-validated')
            finish(startupResult)
            return
          }
          const validation = this.#validation
          if (validation) {
            try {
              finish(validation.parseMethodResult(method, value))
            } catch (error) {
              // The schema issues are for a developer, not for a notice bar.
              console.warn(`[transport] ${method} reply failed validation`, error)
              fail(
                new IndeterminateRequestError(
                  `The server sent an invalid reply to ${method}. Restart ${PRODUCT_NAME} if this keeps happening.`,
                ),
              )
            }
            return
          }
          // Only this ID-indexed owner retains the raw reply. A callback per
          // reply would keep it alive after timeout returned its byte budget.
          this.#responses.set(id, value)
          this.#loadValidation()
        },
        reject: fail,
      }
      // One that is sent again counts from when it is on the line.
      if (!again || FOR_NOW.has(method))
        pending.stopWaiting = patience(pending.waitMs, pending.giveUp)
      this.#pending.set(id, pending)
    })
    if (this.#pending.size === 1) reportStartupMilestone('requests-busy')
    try {
      this.#send(payload, id)
    } catch (error) {
      const pending = this.#pending.get(id)
      this.#removePending(id)
      pending?.reject(asError(error))
    }
    return promise
  }

  #removePending(id: string): void {
    const pending = this.#pending.get(id)
    pending?.stopWaiting?.()
    this.#responseValidationBytes -= pending?.validationBytes ?? 0
    this.#responses.delete(id)
    this.#pending.delete(id)
    this.#inFlight.delete(id)
    if (pending && this.#pending.size === 0 && this.#state === 'open') {
      reportStartupMilestone('requests-idle')
    }
    const index = this.#queue.findIndex((entry) => entry.id === id)
    if (index >= 0) {
      const [entry] = this.#queue.splice(index, 1)
      this.#queuedBytes -= entry!.payload.length * 2
    }
  }

  #send(payload: string, id?: string): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      if (
        (this.#socket.bufferedAmount ?? 0) + new TextEncoder().encode(payload).byteLength >
        TRANSPORT_LIMITS.bufferedBytes
      ) {
        throw new Error('The connection is busy. Wait for it to recover before trying again.')
      }
      this.#socket.send(payload)
      if (id) {
        this.#inFlight.add(id)
        const pending = this.#pending.get(id)
        if (pending) {
          pending.sent = true
          pending.stopWaiting ??= patience(pending.waitMs, pending.giveUp)
        }
      }
      return
    }
    if (this.#queuedBytes + payload.length * 2 > TRANSPORT_LIMITS.queuedBytes) {
      throw new Error('Too much data is waiting for the server. Try again when connected.')
    }
    this.#queue.push({ id, payload })
    this.#queuedBytes += payload.length * 2
  }

  #open(state: ConnectionState): void {
    if (this.#closedByUs) return
    this.#clearReconnectTimer()
    this.#clearConnectTimer()
    this.#setState(state)
    // Sequence numbers are per connection, so a new socket restarts at 1.
    // Carrying the old counter across a reconnect made the gap detector fire
    // on every successful reconnect — a false alarm that would have trained us
    // to ignore the one warning that actually matters.
    this.#lastSequence = 0
    this.#lastFrameAt = 0
    const socket = this.#dial()
    this.#socket = socket
    let opened = false
    this.#stopConnecting = patience(
      THIS_COMPUTER.test(this.#url)
        ? TRANSPORT_LIMITS.connectTimeoutMs
        : TRANSPORT_LIMITS.remoteConnectTimeoutMs,
      () => {
        if (this.#socket === socket && socket.readyState === WebSocket.CONNECTING)
          this.#restartSocket(false)
      },
    )

    socket.onopen = () => {
      // Same replaced-socket guard as onmessage/onclose: an orphan socket
      // must not flush the queue into a connection whose replies are dropped.
      if (this.#socket !== socket) return
      this.#clearConnectTimer()
      if (this.#ownProtocol && socket.protocol !== this.#ownProtocol) {
        this.#refuseServer(socket)
        return
      }
      opened = true
      this.#setMissingServer(undefined)
      this.#hasOpened = true
      const queued = this.#queue.splice(0)
      this.#queuedBytes = 0
      for (const entry of queued) {
        try {
          this.#send(entry.payload, entry.id)
        } catch (error) {
          if (entry.id) {
            const pending = this.#pending.get(entry.id)
            this.#removePending(entry.id)
            pending?.reject(asError(error))
          }
        }
      }
      // State listeners may immediately issue resync reads. Announce the open
      // socket only after older queued mutations are on the wire, preserving
      // request order across the disconnect.
      this.#setState('open')
      // A reconnect announces the chats this window shows again, for agent browser commands.
      void this.request('client.capabilities', clientCapabilities()).catch(() => undefined)
    }

    socket.onmessage = (event) => {
      // A replaced socket can still deliver frames while it finishes closing.
      // The server broadcasts to every open connection, so without this guard
      // each push is applied twice and the thread shows duplicate messages.
      if (this.#socket !== socket) return
      // Reset only after the server actually speaks. A rejected WebSocket can
      // briefly open before an auth close; resetting in onopen made that case
      // reconnect in a zero-delay loop forever.
      this.#reconnectDelayMs = 0
      this.#lastFrameAt = Date.now()
      this.#tellHeard()
      this.#receive(String(event.data), socket)
    }

    socket.onclose = (event) => {
      if (this.#socket !== socket) return
      this.#clearConnectTimer()
      // Calls already transmitted on this socket can never be answered on it —
      // the server's reply died with the connection. Leaving them pending is
      // how a session got stuck at "starting" forever. Those the server does
      // once are sent again; requests still queued survive and flush on
      // reconnect.
      this.#socket = undefined
      this.#tellHeard()
      this.#rejectInFlight(closeRejectionError(event))
      if (this.#closedByUs) return
      if (!opened && this.#ownServerGone()) return
      this.#scheduleReconnect()
    }
  }

  /**
   * After another TasteCode held the port, nothing answering there means that
   * app has gone and this window's own server gave up meanwhile; saying another
   * app runs would be wrong. Look again at the slow pace, not every 100 ms.
   */
  #ownServerGone(): boolean {
    if (!this.#missingServer) return false
    this.#setMissingServer('gone')
    this.#lookForOwnServerLater()
    return true
  }

  #restartSocket(immediate = true): void {
    this.#clearConnectTimer()
    const socket = this.#socket
    this.#socket = undefined
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close()
    this.#tellHeard()
    this.#rejectInFlight()
    if (this.#closedByUs) return
    // A connect that timed out. While the reason is set no socket has opened with the
    // window's own server, which clears it.
    if (!immediate && this.#ownServerGone()) return
    this.#scheduleReconnect(immediate)
  }

  #rejectInFlight(error?: Error): void {
    this.#cancelCaptures()
    this.#validationQueue = []
    this.#validationBytes = 0
    const inFlight = [...this.#inFlight]
    this.#inFlight.clear()
    const again: Queued[] = []
    for (const id of inFlight) {
      const call = this.#pending.get(id)
      if (!call) continue
      if (!error && call.again) {
        // Its answer is here and waits for the validators only.
        if (call.validating) continue
        // One whose time runs on may still end unanswered, and the server may have had it.
        if (!call.forNow) {
          call.stopWaiting?.()
          call.stopWaiting = undefined
          call.sent = false
        }
        again.push({ id, payload: call.again })
        this.#queuedBytes += call.again.length * 2
      } else
        call.reject(error ?? new IndeterminateRequestError('Connection to the server was lost.'))
    }
    // Before anything asked since, as they were.
    this.#queue.unshift(...again)
  }

  #cancelCaptures(): void {
    for (const id of this.#captures) void cancelPreviewCapture(id).catch(() => undefined)
    this.#captures.clear()
  }

  #scheduleReconnect(immediate = false): void {
    if (this.#closedByUs) return
    this.#clearReconnectTimer()
    const coldStart = !this.#hasOpened
    this.#setState(coldStart ? 'connecting' : 'reconnecting')
    const delay = immediate
      ? 0
      : coldStart
        ? Math.min(this.#reconnectDelayMs, 100)
        : this.#reconnectDelayMs
    if (this.#reconnectDelayMs === 0) this.#reconnectDelayMs = 100
    else if (!immediate) this.#reconnectDelayMs = Math.min(this.#reconnectDelayMs * 2, 1_000)
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined
      this.#open(coldStart ? 'connecting' : 'reconnecting')
    }, delay)
  }

  #clearReconnectTimer(): void {
    clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = undefined
  }

  #clearConnectTimer(): void {
    this.#stopConnecting?.()
    this.#stopConnecting = undefined
  }

  #receive(raw: string, source: WebSocket): void {
    const frame = parseIncomingFrame(raw)
    if (!frame) return
    if (frame.kind === 'response') {
      const message = frame.data
      const call = this.#pending.get(message.id)
      if (!call || call.validating) return
      call.validating = true
      if ('error' in message) {
        // A frame without a message must not surface as the literal string
        // "undefined" in the notice bar.
        const text = message.error.message || 'The server reported an error.'
        call.reject(new Error(message.error.detail ? `${text} (${message.error.detail})` : text))
      } else {
        // The budget bounds replies piling up behind the validator. One reply
        // is always admitted: it is already in memory, and refusing it alone
        // made a thread larger than the budget impossible to open (#1943).
        // Over budget, only this call fails. Restarting the socket rejected
        // every other request, and recovery asked for the same reply again,
        // which reconnected without end (#2036).
        const bytes = raw.length * 2
        if (
          this.#responseValidationBytes > 0 &&
          this.#responseValidationBytes + bytes > TRANSPORT_LIMITS.responseValidationBytes
        ) {
          call.reject(
            new IndeterminateRequestError(
              'Too much server data is waiting to be checked. Refresh before trying again.',
            ),
          )
          return
        }
        call.validationBytes = bytes
        this.#responseValidationBytes += bytes
        call.resolve(message.result)
      }
      return
    }

    const { channel, sequence } = frame.data
    const data = frame.data.data

    const expected = this.#lastSequence + 1
    if (this.#lastSequence !== 0 && sequence <= this.#lastSequence) {
      console.warn(`[transport] ignored stale push: last ${this.#lastSequence}, got ${sequence}`)
      return
    }
    // A forward gap means durable pushes were missed. Tell the owner to
    // resync instead of only logging state divergence it cannot repair.
    if (this.#lastSequence !== 0 && sequence !== expected) {
      console.warn(`[transport] push gap: expected ${expected}, got ${sequence}`)
      this.#tellGap(expected, sequence)
    }
    this.#lastSequence = sequence

    const listeners = this.#channelListeners.get(channel)
    const shouldCapture =
      (channel === 'preview.captureRequested' || channel === 'preview.captureCancelled') &&
      canCapturePreview
    if (!shouldCapture && (!listeners || listeners.size === 0)) return

    const validation = this.#validation
    if (validation) {
      this.#dispatchPush(validation, source, channel, data)
      return
    }
    if (this.#pushesDropped) return
    if (
      this.#validationQueue.length >= TRANSPORT_LIMITS.validationFrames ||
      this.#validationBytes + raw.length * 2 > TRANSPORT_LIMITS.validationBytes
    ) {
      // All of them are read again once pushes can be checked. A new connection would bring
      // them no sooner, and fail what is under way on this one.
      this.#validationQueue = []
      this.#validationBytes = 0
      this.#pushesDropped = true
      return
    }
    this.#validationQueue.push({ source, channel, data })
    this.#validationBytes += raw.length * 2
    this.#loadValidation()
  }

  #tellGap(expected: number, received: number): void {
    for (const listener of this.#sequenceGapListeners) {
      try {
        listener(expected, received)
      } catch (error) {
        console.error('[transport] sequence gap listener failed', error)
      }
    }
  }

  #dispatchPush(
    validation: TransportValidation,
    source: WebSocket,
    channel: string,
    data: unknown,
  ): void {
    // A validator chunk can finish loading after a health check replaced the
    // socket. Do not let its queued frames leak into the new connection.
    if (this.#socket !== source || this.#closedByUs) return

    let parsedData: unknown
    if (channel === 'preview.captureCancelled' && canCapturePreview) {
      try {
        const request = validation.parseChannelData('preview.captureCancelled', data)
        this.#captures.delete(request.requestId)
        void cancelPreviewCapture(request.requestId).catch(() => undefined)
      } catch {
        return
      }
    }
    if (channel === 'preview.captureRequested' && canCapturePreview) {
      const request = validation.parsePreviewCaptureRequest(data)
      if (request) {
        if (this.#captures.has(request.requestId)) return
        this.#captures.add(request.requestId)
        parsedData = request
        void capturePreview(request)
          .then((result) => {
            if (this.#socket !== source || !this.#captures.delete(request.requestId)) return
            return this.request('preview.captureResult', result)
          })
          .catch(() => undefined)
          .finally(() => this.#captures.delete(request.requestId))
      }
    }

    const listeners = this.#channelListeners.get(channel)
    if (!listeners || listeners.size === 0) return
    try {
      parsedData ??= validation.parseChannelData(channel as ChannelName, data)
    } catch {
      return
    }
    // One owner's bug must not starve the others, nor escape into the
    // validator loader where it would fail every buffered reply.
    for (const listener of listeners) {
      try {
        listener(parsedData)
      } catch (error) {
        console.error(`[transport] ${channel} listener failed`, error)
      }
    }
  }

  #loadValidation(): void {
    if (this.#validation || this.#validationLoad) return

    this.#validationLoad = import('./transport-validation.js')
      .then((validation) => {
        this.#validation = validation
        this.#validationLoad = undefined
        const queued = this.#validationQueue.splice(0)
        this.#validationBytes = 0
        for (const push of queued) {
          this.#dispatchPush(validation, push.source, push.channel, push.data)
        }
        if (this.#pushesDropped) {
          this.#pushesDropped = false
          this.#tellGap(1, this.#lastSequence)
        }
        // Timeout, disconnect and close remove entries from this map. The
        // one loader continuation only parses replies that still have owners.
        for (const [id, value] of this.#responses) {
          this.#responses.delete(id)
          this.#pending.get(id)?.resolve(value)
        }
      })
      .catch((error: unknown) => {
        console.warn('[transport] protocol validation failed to load', error)
        this.#validationLoad = undefined
        const missedPushes = this.#validationQueue.length > 0
        this.#validationQueue = []
        this.#validationBytes = 0
        for (const id of this.#responses.keys()) {
          this.#pending
            .get(id)
            ?.reject(
              new IndeterminateRequestError(
                `The server reply could not be validated. The operation may have completed. Restart ${PRODUCT_NAME} before trying again.`,
              ),
            )
        }
        if (missedPushes && !this.#closedByUs) this.#restartSocket(false)
      })
  }

  #setState(state: ConnectionState): void {
    if (this.#state === state) return
    this.#state = state
    if (state !== 'open') reportStartupMilestone('requests-busy')
    // State changes are announced from inside connect, the open handshake and
    // reconnect scheduling. One owner's bug must not starve the others or abort
    // that work: an escaped throw would leave the app disconnected for good.
    for (const listener of this.#stateListeners) {
      try {
        listener(state)
      } catch (error) {
        console.error('[transport] connection state listener failed', error)
      }
    }
  }
}

export const Transport = WebSocketTransport
