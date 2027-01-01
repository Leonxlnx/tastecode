import { AppState, type AppStateStatus } from 'react-native'
import * as Device from 'expo-device'
import type { ChannelName, DataOf, MethodName, ParamsOf, ResultOf } from '@harness/contracts'
import { TasteLink, type LinkFramesEvent, type LinkStateEvent } from '../../modules/tastecode-link'
import { Store } from '../store'
import { IndeterminateError, ServerError } from './errors'
import { isTailnetHost, knownHosts, orderedHosts, savePairing, type Pairing } from './pairing'

export { IndeterminateError, ServerError } from './errors'

// Older native builds have none of the optional transport extensions.
type OpenEvent = Extract<LinkStateEvent, { state: 'open' }> & {
  hosts?: string[]
  rtt?: number
  token?: string
  sequence?: number
  resumed?: boolean
  deflate?: boolean
  batch?: boolean
}
type Path = 'Wi-Fi' | 'Tailscale' | 'Cellular' | 'Other'
const native = TasteLink as typeof TasteLink & {
  prepareRoute?: typeof TasteLink.connect
  useRoute?: (attempt: number) => boolean
  retireRoute?: (attempt: number) => void
  cancelRead?: (attempt: number, id: string) => void
  backgroundGrace?: (enabled: boolean) => void
}

/** reconnectingSince persists across retries. Quality reflects the measured
 * round trip. Path describes the winning route, not a promise of reachability. */
export type LinkStatus =
  | { phase: 'idle' }
  | {
      phase: 'connecting'
      reconnectingSince?: number | undefined
      since: number
      error?: string | undefined
    }
  | {
      phase: 'open'
      quality?: 'good' | 'slow'
      path?: Path
      resumed?: boolean
      host: string
      serverName: string
      since: number
    }
  | {
      phase: 'waiting'
      reconnectingSince?: number | undefined
      error: string
      code: string
      retryAt: number
    }
  /** The computer refused this phone; only pairing again helps. */
  | { phase: 'refused'; error: string; code: string }

// A new method must opt in. In particular, a prompt or decision must never wait here.
const reads = new Set<string>([
  'system.info',
  'accounts.list',
  'accounts.pool',
  'acp.agents',
  'alerts.status',
  'preferences.get',
  'attachments.read',
  'commands.list',
  'composer.defaults',
  'models.hidden',
  'models.list',
  'projects.browse',
  'projects.list',
  'providers.list',
  'providers.roster',
  'search.sessions',
  'sidebar.settings',
  'terminal.list',
  'terminal.scripts',
  'thread.changedSince',
  'thread.checkpoints',
  'thread.diff',
  'thread.history',
  'thread.item',
  'thread.queue',
  'thread.settings',
  'thread.subagentTranscript',
  'thread.subagents',
  'thread.turnDiff',
  'thread.unsavedWork',
  'workspace.diff',
  'workspace.branches',
  'pullRequests.forCheckout',
  'pullRequests.list',
  'pullRequests.detail',
  'pullRequests.files',
  'pullRequests.metadataOptions',
  'schedules.list',
] satisfies MethodName[])

type Pending = {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  sent: boolean
  attempt: number
  cleanup: () => void
  cacheKey?: string | undefined
  cached?: Snapshot | undefined
}

/** Retries back off 1, 2, 4, 8 seconds, then keep trying every 10 while the app is open. */
const MAX_RETRY_MS = 10_000
const HEALTH_INTERVAL_MS = 20_000
/** How often a link is looked at for that; the look itself costs nothing. */
const HEALTH_TICK_MS = 5_000
/** A write that hears nothing at all for this long has the link checked for it. */
const SILENT_WRITE_MS = 5_000
/** While the link runs over Tailscale on Wi-Fi, how soon and how often the local way is tried. */
const LOCAL_FIRST_MS = 1_500
const LOCAL_AGAIN_MS = 60_000
type Snapshot = { tag: string; result: unknown }
const snapshots = new Set([
  'projects.list',
  'models.list',
  'providers.list',
  'providers.roster',
  'accounts.list',
  'models.hidden',
  'composer.defaults',
  'thread.settings',
  'sidebar.settings',
  'projects.browse',
  'commands.list',
  'workspace.branches',
  'pullRequests.list',
  'schedules.list',
  'thread.queue',
  'accounts.pool',
])
// Only these small reads share a transport message. Writes always have their
// own delivery state and are never held for a batch.
const later = new Set([
  'providers.list',
  'providers.roster',
  'accounts.list',
  'models.hidden',
  'composer.defaults',
  'sidebar.settings',
  'alerts.status',
  'preferences.get',
  'models.list',
  'accounts.pool',
])
const together = new Set([
  ...later,
  'projects.list',
  'thread.settings',
  'thread.queue',
  'thread.history',
  'workspace.diff',
])
type Outgoing = { id: string; frame: string }

/** How long an attempt someone sees stays on screen, so an instant refusal does not flash. */
const SHOWN_ATTEMPT_MS = 600
const REFUSALS = new Set(['not_paired', 'pairing_expired', 'bad_key', 'bad_hello'])

/**
 * The phone's side of the protocol, over the native encrypted link. Requests
 * that only read can wait for a connection. A write never crosses a disconnect.
 */
export class Connection {
  // The current host has no connection-management RPC handlers. Keep the
  // optional model service absent until a compatible host offers it.
  readonly modelConnections?: {
    [
      M in Extract<MethodName, `connections.${string}`> as M extends `connections.${infer Action}`
        ? Action
        : never
    ]: (params: ParamsOf<M>) => Promise<ResultOf<M>>
  }
  readonly status = new Store<LinkStatus>({ phase: 'idle' })
  #pairing: Pairing | undefined
  #attempt = 0
  #pending = new Map<string, Pending>()
  #queue: Outgoing[] = []
  #nextReads: Outgoing[] = []
  #later: Outgoing[] = []
  #release: ReturnType<typeof setTimeout> | undefined
  #batch = false
  #deflate = false
  #shared = new Map<string, Promise<unknown>>()
  #nextId = 1
  #token = ''
  #rtt = 0
  #path: Path = 'Other'
  #metered = false
  #preferred = new Map<string, string>()
  #reconnectingSince: number | undefined
  #route = 0
  #draining = new Set<number>()
  #cache = new Map<string, Snapshot>()
  #lastSequence = 0
  #lastFrameAt = 0
  #channels = new Map<string, Set<(data: unknown) => void>>()
  #openListeners = new Set<() => void>()
  #gapListeners = new Set<() => void>()
  #retryTimer: ReturnType<typeof setTimeout> | undefined
  #retryDelay = 0
  #healthTimer: ReturnType<typeof setInterval> | undefined
  #localTimer: ReturnType<typeof setTimeout> | undefined
  #probeAttempt: number | undefined
  #appState: string = AppState.currentState ?? 'active'
  #network: string | undefined
  #graceUntil = 0
  #onPairingChange: (pairing: Pairing) => void = () => {}

  constructor() {
    TasteLink.addListener('onLinkState', (event) => this.#onState(event))
    TasteLink.addListener('onLinkFrames', (event) => this.#onFrames(event))
    TasteLink.addListener('onPathChange', (event) => {
      // The first report is the network the link started on; a repeat of it changes nothing.
      const path = event as typeof event & {
        constrained?: boolean
        network?: string
        cellular?: boolean
        unlock?: boolean
        betterRoute?: number
      }
      this.#path = path.wifi ? 'Wi-Fi' : path.cellular ? 'Cellular' : 'Other'
      this.#metered = path.expensive || !!path.constrained
      const network = `${event.satisfied} ${event.wifi} ${event.expensive} ${path.network ?? ''}`
      const changed = this.#network !== undefined && network !== this.#network
      this.#network = network
      const better = !!path.betterRoute && path.betterRoute === this.#attempt
      if ((!changed && !path.unlock && !better) || !event.satisfied || this.#appState !== 'active')
        return
      if (this.status.get().phase === 'open') {
        if (!this.#prepareRoute()) this.#checkHealth(true)
      } else this.#retry(false)
    })
    AppState.addEventListener('change', (state) => this.#onAppState(state))
  }

  /** Smaller pages on expensive, constrained and high-latency paths. */
  get lowData(): boolean {
    return this.#metered || this.#rtt >= 200 || this.status.get().phase !== 'open'
  }

  get compactHistory(): boolean {
    return this.#deflate
  }

  get pairing(): Pairing | undefined {
    return this.#pairing
  }

  /** Called when the link learns something to remember: the device id, the address that worked. */
  onPairingChange(listener: (pairing: Pairing) => void): void {
    this.#onPairingChange = listener
  }

  start(pairing: Pairing): void {
    // Nothing queued for one computer may be delivered to another.
    if (this.#pairing && this.#pairing.key !== pairing.key) this.stop()
    this.#pairing = pairing
    this.#retryDelay = 0
    this.#connect()
  }

  stop(): void {
    this.#pauseReads()
    this.#pairing = undefined
    this.#cache.clear()
    this.#token = ''
    this.#preferred.clear()
    this.#rtt = this.#route = this.#lastSequence = 0
    this.#reconnectingSince = undefined
    this.#draining.clear()
    this.#attempt = 0
    this.#probeAttempt = undefined
    clearTimeout(this.#retryTimer)
    clearInterval(this.#healthTimer)
    clearTimeout(this.#localTimer)
    TasteLink.close()
    this.#rejectSent()
    this.#rejectAll(new Error('Disconnected from the computer.'))
    this.#queue = []
    this.status.set({ phase: 'idle' })
  }

  /** Keeps a name the person chose for the computer, or goes back to its own with none. */
  relabel(label: string | undefined): void {
    const pairing = this.#pairing
    if (!pairing) return
    const next: Pairing = { ...pairing }
    if (label) next.label = label
    else delete next.label
    this.#pairing = next
    savePairing(next)
    this.#onPairingChange(next)
  }

  /** Tries again now, as Try Again asks. */
  reconnectNow(): void {
    this.#retry(true)
  }

  request<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
    timeoutMs = reads.has(method) ? (this.lowData ? 180_000 : 60_000) : 60_000,
    signal?: AbortSignal,
  ): Promise<ResultOf<M>> {
    const status = this.status.get()
    if (status.phase === 'refused') return Promise.reject(new Error(status.error))
    if (
      method === 'thread.sendTurn' &&
      ((params as ParamsOf<'thread.sendTurn'>).attachments?.length ?? 0) > 32
    )
      return Promise.reject(Error('Attach at most 32 files.'))
    if (
      method === 'attachments.saveImage' &&
      (params as ParamsOf<'attachments.saveImage'>).data.length > 34_952_536
    )
      return Promise.reject(Error('Choose a picture of 25 MB or less.'))
    if (!reads.has(method)) this.#shared.clear()
    const share =
      this.#batch && !signal && status.phase === 'open' && snapshots.has(method)
        ? JSON.stringify([method, params, timeoutMs])
        : undefined
    const inFlight = share && this.#shared.get(share)
    if (inFlight) return inFlight as Promise<ResultOf<M>>
    const id = String(this.#nextId++)
    const cacheKey =
      this.#token && snapshots.has(method) ? JSON.stringify([method, params]) : undefined
    const cached = cacheKey ? this.#cache.get(cacheKey) : undefined
    const frame = JSON.stringify({
      id,
      method,
      params,
      known: cacheKey ? (cached?.tag ?? '') : undefined,
    })
    const limit = method === 'attachments.saveImage' ? 35_000_000 : 4 * 1024 * 1024
    if (
      frame.length > limit ||
      (frame.length * 3 > limit &&
        method !== 'attachments.saveImage' &&
        new TextEncoder().encode(frame).length > limit)
    )
      return Promise.reject(Error('Send a smaller message.'))
    const result = new Promise<ResultOf<M>>((resolve, reject) => {
      const cancel = () => {
        const pending = this.#pending.get(id)
        if (!pending) return
        if (pending.sent && reads.has(method)) native.cancelRead?.(pending.attempt, id)
        this.#finish(id, pending)
        this.#queue = this.#queue.filter((entry) => entry.id !== id)
        reject(
          signal?.aborted
            ? new Error('Read cancelled.')
            : pending.sent && !reads.has(method)
              ? new IndeterminateError('The computer did not answer. It may still have done it.')
              : new Error('The computer is not reachable right now.'),
        )
      }
      const timer = setTimeout(cancel, timeoutMs)
      this.#pending.set(id, {
        method,
        cacheKey,
        cached,
        resolve: (value) => resolve(value as ResultOf<M>),
        reject,
        timer,
        sent: false,
        attempt: 0,
        cleanup: () => signal?.removeEventListener('abort', cancel),
      })
      if (signal && reads.has(method)) {
        if (signal.aborted) return cancel()
        signal.addEventListener('abort', cancel, { once: true })
      }
      this.#send(id, frame)
    })
    if (share) {
      this.#shared.set(share, result)
      const forget = () => {
        if (this.#shared.get(share) === result) this.#shared.delete(share)
      }
      // Startup observers can ask for the same project list in their promise
      // continuations. Share only this tick. Any intervening push or write wins.
      void result.then(() => setTimeout(forget, 0), forget)
    }
    return result
  }

  on<C extends ChannelName>(channel: C, listener: (data: DataOf<C>) => void): () => void {
    let listeners = this.#channels.get(channel)
    if (!listeners) {
      listeners = new Set()
      this.#channels.set(channel, listeners)
    }
    const dispatch = listener as (data: unknown) => void
    listeners.add(dispatch)
    return () => listeners.delete(dispatch)
  }

  /** Every time the link (re)opens, after queued requests went out. */
  onOpen(listener: () => void): () => void {
    this.#openListeners.add(listener)
    return () => this.#openListeners.delete(listener)
  }

  /** Pushes were missed; whoever shows live state reads it again. */
  onGap(listener: () => void): () => void {
    this.#gapListeners.add(listener)
    return () => this.#gapListeners.delete(listener)
  }

  #pauseReads() {
    clearTimeout(this.#release)
    this.#release = undefined
    this.#queue.push(...this.#nextReads, ...this.#later)
    this.#nextReads = []
    this.#later = []
    this.#batch = false
    this.#deflate = false
    this.#shared.clear()
  }

  #releaseReads() {
    clearTimeout(this.#release)
    this.#release = undefined
    for (const entry of this.#later.splice(0)) this.#send(entry.id, entry.frame)
  }

  #flushReads() {
    const entries = this.#nextReads.splice(0).filter(({ id }) => this.#pending.has(id))
    if (!entries.length) return
    if (entries.length > 1) {
      try {
        if (TasteLink.send('[' + entries.map((e) => e.frame).join(',') + ']')) {
          for (const { id } of entries) {
            const pending = this.#pending.get(id)
            if (pending) {
              pending.attempt = this.#attempt
              pending.sent = true
            }
          }
          return
        }
      } catch {
        for (const { id } of entries) {
          const pending = this.#pending.get(id)
          if (pending) {
            this.#finish(id, pending)
            pending.reject(new Error('The link failed.'))
          }
        }
        return
      }
    }
    for (const { id, frame } of entries) this.#send(id, frame, true)
  }

  #send(id: string, frame: string, immediate = false): void {
    const pending = this.#pending.get(id)
    if (!pending) return
    if (
      !immediate &&
      this.#batch &&
      this.status.get().phase === 'open' &&
      together.has(pending.method) &&
      frame.length <= 1024
    ) {
      if (this.#release && later.has(pending.method)) {
        this.#later.push({ id, frame })
        return
      }
      this.#nextReads.push({ id, frame })
      if (this.#nextReads.length === 1) queueMicrotask(() => this.#flushReads())
      if (this.#nextReads.length === 8) this.#flushReads()
      return
    }
    try {
      if (this.status.get().phase === 'open' && TasteLink.send(frame)) {
        pending.sent = true
        pending.attempt = this.#attempt
        if (!reads.has(pending.method)) this.#watchWrite(id)
        return
      }
    } catch {
      this.#finish(id, pending)
      pending.reject(
        new IndeterminateError('The link failed. Check your computer before trying again.'),
      )
      return
    }
    if (reads.has(pending.method)) {
      this.#queue.push({ id, frame })
      return
    }
    this.#finish(id, pending)
    pending.reject(new Error('Disconnected. Nothing was sent. Reconnect and try again.'))
  }

  #retry(shown: boolean): void {
    if (!this.#pairing || this.status.get().phase === 'refused') return
    this.#retryDelay = 0
    this.#connect(shown)
  }

  /**
   * Starts an attempt. One in the background leaves a failure on screen until
   * it opens or fails differently, so the screens do not flicker on every try.
   */
  #connect(shown = false): void {
    const pairing = this.#pairing
    if (!pairing) return
    clearTimeout(this.#retryTimer)
    clearInterval(this.#healthTimer)
    clearTimeout(this.#localTimer)
    this.#pauseReads()
    this.#route = 0
    this.#draining.clear()
    this.#probeAttempt = undefined
    this.#attempt = 0
    this.#rejectSent()
    const previous = this.status.get()
    if (previous.phase === 'open') this.#reconnectingSince ??= Date.now()
    if (shown || previous.phase !== 'waiting') {
      this.status.set({
        phase: 'connecting',
        reconnectingSince: this.#reconnectingSince,
        since: previous.phase === 'connecting' ? previous.since : Date.now(),
        error:
          previous.phase === 'waiting' || previous.phase === 'connecting'
            ? previous.error
            : undefined,
      })
    }
    try {
      this.#attempt = TasteLink.connect(this.#options(pairing))
    } catch {
      this.#rejectAll(new Error('Could not start the encrypted link.'))
      this.#queue = []
      this.status.set({
        phase: 'refused',
        error: 'Could not start the encrypted link. Check the pairing code and device key.',
        code: 'bad_key',
      })
    }
  }

  #options(pairing: Pairing, localOnly = false) {
    const hosts = orderedHosts(pairing, {
      away: this.#path === 'Cellular',
      lead: this.#preferred.get(this.#network ?? ''),
    })
    return {
      key: pairing.key,
      port: pairing.port,
      hosts: localOnly ? hosts.filter((host) => !isTailnetHost(host)) : hosts,
      hello: JSON.stringify({
        v: 1,
        name: phoneName().trim().slice(0, 80) || 'Phone',
        pair: pairing.secret,
        transport: 'parts1',
        deflate: true,
        batch: true,
        resume: this.#token ? { token: this.#token, sequence: this.#lastSequence } : undefined,
      }),
    }
  }

  #prepareRoute(localOnly = false) {
    if (this.#draining.size >= 2 || !this.#pairing || !native.prepareRoute || !native.useRoute)
      return false
    if (this.#route) return true
    try {
      this.#route = native.prepareRoute(this.#options(this.#pairing, localOnly))
      return true
    } catch {
      return false
    }
  }

  /**
   * Tailscale reaches the computer from everywhere, so nothing would ever lead back to the
   * local network: while the link runs over it on Wi-Fi, the local addresses are tried beside
   * it. One that answers takes over as any better route does; the link in use never waits.
   */
  #seekLocal(wait: number) {
    clearTimeout(this.#localTimer)
    const status = this.status.get()
    if (status.phase !== 'open' || !isTailnetHost(status.host) || this.#path === 'Cellular') return
    if (this.#pairing?.hosts.every(isTailnetHost) !== false) return
    this.#localTimer = setTimeout(() => {
      if (this.#appState === 'active') this.#prepareRoute(true)
      this.#seekLocal(LOCAL_AGAIN_MS)
    }, wait)
  }

  /** The computer's addresses change under an open link too: Tailscale switched on, new Wi-Fi. */
  #learnHosts(hosts: readonly string[] | undefined) {
    const pairing = this.#pairing
    const status = this.status.get()
    if (!pairing || !hosts?.length || status.phase !== 'open') return
    const next = knownHosts(status.host, hosts, pairing.hosts)
    if (next.join() === pairing.hosts.join()) return
    const known = { ...pairing, hosts: next }
    try {
      savePairing(known)
    } catch {
      return // Learnt again with the next answer.
    }
    this.#pairing = known
    this.#onPairingChange(known)
    this.#seekLocal(LOCAL_FIRST_MS)
  }

  #retire(attempt: number) {
    if (!this.#draining.has(attempt)) return
    for (const request of this.#pending.values()) if (request.attempt === attempt) return
    this.#draining.delete(attempt)
    native.retireRoute?.(attempt)
  }

  #finish(id: string, pending: Pending) {
    this.#pending.delete(id)
    clearTimeout(pending.timer)
    pending.cleanup()
    this.#retire(pending.attempt)
  }

  #onState(event: LinkStateEvent): void {
    if (!this.#pairing) return
    if (this.#draining.has(event.attempt)) {
      this.#rejectSent(event.attempt)
      this.#retire(event.attempt)
      return
    }
    if (this.#route && event.attempt === this.#route) {
      this.#route = 0
      if (event.state !== 'open' || !native.useRoute?.(event.attempt)) {
        native.retireRoute?.(event.attempt)
        if (!this.#attempt) this.#retryIfActive()
        else this.#checkHealth(true)
        return
      }
      const old = this.#attempt
      this.#attempt = event.attempt
      this.#probeAttempt = undefined
      if (old) {
        this.#draining.add(old)
        this.#retire(old)
      }
    }
    if (!this.#attempt || event.attempt !== this.#attempt) return
    if (event.state === 'open') {
      this.#opened(event)
      return
    }
    clearInterval(this.#healthTimer)
    clearTimeout(this.#localTimer)
    this.#pauseReads()
    this.#attempt = 0
    this.#probeAttempt = undefined
    const previous = this.status.get()
    this.#rejectSent(event.attempt)
    if (REFUSALS.has(event.code)) {
      this.#route = 0
      this.#draining.clear()
      TasteLink.close()
      this.#rejectAll(new Error(event.error))
      this.#queue = []
      this.status.set({ phase: 'refused', error: event.error, code: event.code })
      return
    }
    if (previous.phase === 'open') {
      // A link that dropped while open usually comes straight back.
      this.#reconnectingSince ??= Date.now()
      this.status.set({
        phase: 'connecting',
        since: Date.now(),
        reconnectingSince: this.#reconnectingSince,
        error: event.error,
      })
      // A replacement may already be halfway through authentication. Starting
      // over here would discard it every time a cellular handoff takes >200 ms.
      if (this.#route) {
        native.retireRoute?.(event.attempt)
        return
      }
      // One quiet retry during a short lock. Never start a periodic background poll.
      const grace = this.#appState === 'background' && Date.now() + 5000 < this.#graceUntil
      this.#retryTimer = setTimeout(
        () => {
          if (grace && this.#appState === 'background' && Date.now() < this.#graceUntil) {
            this.#graceUntil = 0
            this.#connect()
          } else this.#retryIfActive()
        },
        grace ? 5000 : 200 + Math.random() * 100,
      )
      return
    }
    const delay = this.#nextDelay(event.code)
    const shownFor =
      previous.phase === 'connecting' ? Date.now() - previous.since : SHOWN_ATTEMPT_MS
    this.#retryTimer = setTimeout(
      () => {
        this.status.set({
          phase: 'waiting',
          reconnectingSince: this.#reconnectingSince,
          error: event.error,
          code: event.code,
          retryAt: Date.now() + delay,
        })
        this.#retryTimer = setTimeout(() => this.#retryIfActive(), delay)
      },
      Math.max(0, SHOWN_ATTEMPT_MS - shownFor),
    )
  }

  #retryIfActive(): void {
    if (this.#appState === 'active') this.#connect()
  }

  #opened(event: OpenEvent): void {
    clearTimeout(this.#retryTimer)
    const { host, deviceId, serverName, hosts } = event
    this.#rtt = event.rtt ?? 0
    this.#reconnectingSince = undefined
    if (this.#network) {
      if (this.#preferred.size >= 16) this.#preferred.clear()
      this.#preferred.set(this.#network, host)
    }
    const pairing = this.#pairing
    if (pairing) {
      const next: Pairing = { ...pairing, lastHost: host, name: serverName || pairing.name }
      if (hosts?.length) next.hosts = knownHosts(host, hosts, pairing.hosts)
      if (pairing.secret) {
        delete next.secret
        next.deviceId = deviceId
        next.pairedAt = Date.now()
      }
      if (
        next.lastHost !== pairing.lastHost ||
        next.name !== pairing.name ||
        next.hosts.join() !== pairing.hosts.join() ||
        next.secret !== pairing.secret
      ) {
        try {
          savePairing(next)
        } catch {
          this.stop()
          this.status.set({
            phase: 'refused',
            error: 'Could not save this pairing in Keychain.',
            code: 'keychain',
          })
          return
        }
        this.#pairing = next
        this.#onPairingChange(next)
      }
    }
    this.#retryDelay = 0
    const resumed = !!event.resumed && !!this.#token && event.token === this.#token
    this.#pauseReads()
    this.#token = event.token ?? ''
    this.#batch = !!event.batch
    this.#deflate = !!event.deflate
    if (this.#batch) this.#release = setTimeout(() => this.#releaseReads(), 2500)
    if (!resumed) this.#lastSequence = event.sequence ?? 0
    this.#lastFrameAt = Date.now()
    const path = isTailnetHost(host) ? 'Tailscale' : this.#path
    this.status.set({
      phase: 'open',
      host,
      serverName,
      since: Date.now(),
      path,
      quality: this.#rtt >= 200 ? 'slow' : 'good',
      resumed,
    })
    const queued = this.#queue.splice(0)
    for (const entry of queued) {
      if (this.#pending.has(entry.id)) this.#send(entry.id, entry.frame)
    }
    clearInterval(this.#healthTimer)
    this.#healthTimer = setInterval(() => this.#checkHealth(), HEALTH_TICK_MS)
    this.#seekLocal(LOCAL_FIRST_MS)
    for (const listener of this.#openListeners) listener()
  }

  #nextDelay(code: string): number {
    if (code === 'disabled' || code === 'local_network_denied' || code === 'update_required')
      return MAX_RETRY_MS
    this.#retryDelay = this.#retryDelay === 0 ? 1_000 : Math.min(this.#retryDelay * 2, MAX_RETRY_MS)
    return Math.round(this.#retryDelay * (0.85 + Math.random() * 0.15))
  }

  #onFrames(event: LinkFramesEvent): void {
    const draining = this.#draining.has(event.attempt)
    if (
      !draining &&
      (!this.#attempt || event.attempt !== this.#attempt || this.status.get().phase !== 'open')
    )
      return
    if (!draining) this.#lastFrameAt = Date.now()
    for (const raw of event.frames) {
      let frame: Record<string, unknown>
      try {
        frame = JSON.parse(raw) as Record<string, unknown>
      } catch {
        continue
      }
      if (typeof frame['channel'] === 'string') {
        if (!draining) this.#onPush(frame)
      } else if (typeof frame['id'] === 'string') this.#onResponse(frame, event.attempt)
    }
  }

  #onPush(frame: Record<string, unknown>): void {
    // The per-socket greeting is not a data change. It commonly arrives
    // between the initial list request and the outbox asking for the same list.
    if (this.#shared.size && frame['channel'] !== 'server.welcome') this.#shared.clear()
    const sequence = frame['sequence']
    if (typeof sequence === 'number') {
      if (this.#lastSequence !== 0 && sequence <= this.#lastSequence) return
      const gap = (!!this.#token || this.#lastSequence !== 0) && sequence !== this.#lastSequence + 1
      this.#lastSequence = sequence
      if (gap) for (const listener of this.#gapListeners) listener()
    }
    const listeners = this.#channels.get(String(frame['channel']))
    if (!listeners) return
    for (const listener of listeners) {
      try {
        listener(frame['data'])
      } catch (error) {
        console.error(`[link] ${String(frame['channel'])} listener failed`, error)
      }
    }
  }

  #onResponse(frame: Record<string, unknown>, attempt: number): void {
    const id = String(frame['id'])
    const pending = this.#pending.get(id)
    if (!pending || pending.attempt !== attempt) return
    this.#finish(id, pending)
    if (this.#release && pending.method === 'projects.list' && attempt === this.#attempt) {
      clearTimeout(this.#release)
      this.#release = setTimeout(() => this.#releaseReads(), this.lowData ? 350 : 0)
    }
    const error = frame['error'] as { message?: string; detail?: string; code?: string } | undefined
    if (error) {
      const message = error.message || 'The computer reported an error.'
      pending.reject(
        new ServerError(error.detail ? `${message} (${error.detail})` : message, error.code),
      )
    } else {
      if (pending.cached && frame['unchanged'] === pending.cached.tag) {
        pending.resolve(pending.cached.result)
        return
      }
      if (pending.cacheKey && typeof frame['tag'] === 'string' && attempt === this.#attempt) {
        if (this.#cache.size >= 16) this.#cache.clear()
        this.#cache.set(pending.cacheKey, { tag: frame['tag'], result: frame['result'] })
      }
      pending.resolve(frame['result'])
    }
  }

  #rejectSent(attempt?: number): void {
    for (const [id, pending] of this.#pending) {
      if (!pending.sent || (attempt !== undefined && pending.attempt !== attempt)) continue
      this.#finish(id, pending)
      pending.reject(
        new IndeterminateError('The link to the computer dropped. It may still have done it.'),
      )
    }
  }

  #rejectAll(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.cleanup()
      pending.reject(error)
    }
    this.#pending.clear()
  }

  /**
   * Somebody waits for this one. A computer that fell asleep closes nothing, so without an
   * answer or anything else from it the link is checked now, not at the next quiet interval.
   */
  #watchWrite(id: string) {
    const sentAt = Date.now()
    setTimeout(() => {
      if (this.#pending.has(id) && this.#lastFrameAt < sentAt) this.#checkHealth(true)
    }, SILENT_WRITE_MS)
  }

  #checkHealth(force = false): void {
    if (this.#appState !== 'active' || this.status.get().phase !== 'open') return
    if (!force && Date.now() - this.#lastFrameAt < HEALTH_INTERVAL_MS) return
    const attempt = this.#attempt
    if (this.#probeAttempt === attempt) return
    this.#probeAttempt = attempt
    const lastFrame = this.#lastFrameAt
    const start = Date.now()
    const timeout =
      this.#token || this.#rtt >= 200 ? Math.max(12_000, Math.min(45_000, this.#rtt * 12)) : 4000
    void this.request('system.info', {}, timeout)
      .then((info) => {
        if (attempt !== this.#attempt) return
        this.#rtt = Math.round((this.#rtt * 3 + Date.now() - start) / 4)
        this.#learnHosts(info?.hosts)
      })
      .catch(() => {
        if (
          attempt !== this.#attempt ||
          this.#appState !== 'active' ||
          this.#lastFrameAt !== lastFrame
        )
          return
        if (this.status.get().phase === 'open') this.#retry(false)
      })
      .finally(() => {
        if (attempt === this.#probeAttempt) this.#probeAttempt = undefined
      })
  }

  #onAppState(state: AppStateStatus): void {
    const previous = this.#appState
    this.#appState = state
    this.#graceUntil = state === 'background' && native.backgroundGrace ? Date.now() + 20_000 : 0
    if (state === 'active' || state === 'background')
      native.backgroundGrace?.(state === 'background')
    if (state !== 'active' || previous === 'active') return
    // Coming back from the background: the socket may have died while suspended.
    if (this.status.get().phase === 'open') {
      this.#checkHealth(true)
    } else {
      this.#retry(false)
    }
  }
}

function phoneName(): string {
  const name = Device.deviceName
  // Without a special entitlement iOS reports only "iPhone"; the model says more.
  if (name && !/^(iPhone|iPad)$/.test(name)) return name
  return Device.modelName ?? name ?? 'iPhone'
}
