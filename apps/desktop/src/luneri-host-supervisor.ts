/**
 * The designer's host process (src/host): terminals, files, git, GitHub, MCP servers,
 * skills and the iOS simulator. It runs as an Electron utility process and talks to each
 * page of the interface over a MessagePort of its own; main only introduces the two ends.
 *
 * This keeps it alive: a host that exits while the app runs is started again with a short
 * back-off, and every page that had a port gets a fresh one without asking. Stopping asks
 * the host to end its terminals (each as a tree) and exit; a host that does not exit in
 * time is ended, on Windows with its whole process tree, so no shell started under ConPTY
 * outlives the app.
 */

/** What main needs from the utility process. */
export interface HostChild {
  readonly pid: number | undefined
  postMessage(message: unknown, transfer?: unknown[]): void
  kill(): boolean
  onExit(listener: (code: number) => void): void
}

/** A page that asked for a port: its webContents, narrowed. */
export interface PortTarget {
  readonly id: number
  isDestroyed(): boolean
  postMessage(channel: string, message: unknown, transfer: unknown[]): void
  once(event: 'destroyed', listener: () => void): unknown
}

export interface HostChannel {
  port1: unknown
  port2: unknown
}

export const HOST_PORT_CHANNEL = 'luneri:hostPort'
export const HOST_RESTART_DELAYS_MS = [250, 1_000, 3_000] as const
export const HOST_MAX_RESTARTS = 5
export const HOST_RESTART_WINDOW_MS = 60_000
export const HOST_SHUTDOWN_GRACE_MS = 2_000

export type LuneriHostOptions = {
  launch: () => HostChild
  createChannel: () => HostChannel
  /** Ends the process and every process under it. */
  killTree: (pid: number) => Promise<void>
  platform?: NodeJS.Platform
  now?: () => number
  restartDelaysMs?: readonly number[]
  maxRestarts?: number
  restartWindowMs?: number
  shutdownGraceMs?: number
  onLog?: (line: string) => void
  onGaveUp?: () => void
}

export class LuneriHost {
  private child: HostChild | undefined
  private readonly targets = new Map<number, PortTarget>()
  private readonly crashes: number[] = []
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private stopping: Promise<void> | undefined
  private gaveUp = false

  constructor(private readonly options: LuneriHostOptions) {}

  /** Starts the host if it is not running. Idempotent. */
  start(): void {
    if (this.child || this.stopping) return
    const child = this.options.launch()
    this.child = child
    child.onExit((code) => this.exited(child, code))
  }

  get running(): boolean {
    return this.child !== undefined
  }

  /** Gives `target` its own port to the host, starting the host if needed. */
  connect(target: PortTarget): void {
    if (this.stopping || target.isDestroyed()) return
    if (!this.targets.has(target.id)) {
      target.once('destroyed', () => {
        if (this.targets.get(target.id) === target) this.targets.delete(target.id)
      })
    }
    this.targets.set(target.id, target)
    // A page asking again after the restarts gave up (a reload) gets one more try.
    if (this.gaveUp && !this.child && !this.restartTimer) {
      this.gaveUp = false
      this.crashes.length = 0
    }
    if (!this.child) {
      if (this.restartTimer || this.gaveUp) return
      this.start()
    }
    this.introduce(target)
  }

  /** Asks the host to end its terminals, then ends it. Never restarts afterwards. */
  stop(): Promise<void> {
    this.stopping ??= this.stopNow()
    return this.stopping
  }

  private introduce(target: PortTarget): void {
    const child = this.child
    if (!child || target.isDestroyed()) return
    const { port1, port2 } = this.options.createChannel()
    try {
      child.postMessage({ type: 'connect' }, [port1])
      target.postMessage(HOST_PORT_CHANNEL, null, [port2])
    } catch (error) {
      this.log(`could not hand a page its port: ${String(error)}`)
    }
  }

  private exited(child: HostChild, code: number): void {
    if (this.child !== child) return
    this.child = undefined
    if (this.stopping) return
    this.log(`host exited with code ${code}`)
    const now = this.now()
    const windowMs = this.options.restartWindowMs ?? HOST_RESTART_WINDOW_MS
    while (this.crashes.length && now - this.crashes[0]! > windowMs) this.crashes.shift()
    this.crashes.push(now)
    if (this.crashes.length > (this.options.maxRestarts ?? HOST_MAX_RESTARTS)) {
      this.gaveUp = true
      this.log('host keeps exiting; not restarting it until a page reloads')
      this.options.onGaveUp?.()
      return
    }
    const delays = this.options.restartDelaysMs ?? HOST_RESTART_DELAYS_MS
    const delay = delays[Math.min(this.crashes.length - 1, delays.length - 1)] ?? 0
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      if (this.stopping) return
      this.start()
      for (const target of [...this.targets.values()]) {
        if (target.isDestroyed()) this.targets.delete(target.id)
        else this.introduce(target)
      }
    }, delay)
  }

  private async stopNow(): Promise<void> {
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = undefined
    const child = this.child
    if (!child) return
    const pid = child.pid
    const exited = new Promise<void>((resolve) => child.onExit(() => resolve()))
    try {
      child.postMessage({ type: 'shutdown' })
    } catch {
      // Already gone.
    }
    const grace = this.options.shutdownGraceMs ?? HOST_SHUTDOWN_GRACE_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const ended = await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), grace)
      }),
    ])
    if (timer) clearTimeout(timer)
    if (!ended) {
      // A Windows process that is killed leaves its children running: end the tree. A host
      // that ended by itself has already ended its terminals' trees.
      if ((this.options.platform ?? process.platform) === 'win32' && pid !== undefined) {
        await this.options.killTree(pid).catch((error: unknown) => {
          this.log(`could not end the host's process tree: ${String(error)}`)
          child.kill()
        })
      } else child.kill()
    }
    this.child = undefined
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private log(line: string): void {
    this.options.onLog?.(line)
  }
}
