import type { ConnectionState, Transport } from '../../../ui/src/engine/lib/transport.js'

type CloseResource = (transport: Transport, id: string, resourceId?: string) => Promise<unknown>
type WorkspaceLease = { views: number; id?: string | undefined; resourceId?: string }
const RETRY_DELAYS = [250, 1_000, 4_000] as const

type PendingClose = {
  key: string
  lease?: WorkspaceLease | undefined
  attempted: boolean
  inFlight: boolean
  retries: number
  timer: ReturnType<typeof setTimeout> | undefined
}

/** Keep close intent outside the pane without queueing expiring offline requests. */
class WorkspaceOwnership {
  readonly leases = new Map<string, WorkspaceLease>()
  readonly pending = new Map<string, PendingClose>()
  offState: (() => void) | undefined

  constructor(
    readonly transport: Transport,
    readonly closeResource: CloseResource,
    readonly createId?: () => string,
  ) {}

  acquire(key: string) {
    let lease = this.leases.get(key)
    if (!lease) {
      for (const [pendingId, close] of this.pending) {
        if (close.key !== key) continue
        // A transmitted release belongs to the previous view generation, even
        // if its acknowledgement was lost. A new claim can share its provider.
        if (this.createId && close.attempted) continue
        lease = close.lease
        this.forget(pendingId, close)
      }
      lease ??= { views: 0, id: this.createId?.() }
      this.leases.set(key, lease)
    }
    lease.views += 1
    return {
      id: lease.id,
      setResourceId: (id: string) => {
        lease.resourceId = id
      },
      release: () => {
        if (--lease.views > 0) return
        this.leases.delete(key)
        if (lease.id) this.close(key, lease.id, lease)
      },
      closeWhenUnleased: (id: string) => this.close(key, id),
    }
  }

  held(key: string, id: string): boolean {
    const lease = this.leases.get(key)
    return lease !== undefined && (lease.id === undefined || lease.id === id)
  }

  close(key: string, id: string, lease?: WorkspaceLease): void {
    if (this.held(key, id) || this.pending.has(id) || this.transport.state === 'closed') return
    const close: PendingClose = {
      key,
      lease,
      attempted: false,
      inFlight: false,
      retries: 0,
      timer: undefined,
    }
    this.pending.set(id, close)
    this.offState ??= this.transport.onState((state) => this.onState(state))
    this.send(id, close)
  }

  onState(state: ConnectionState): void {
    for (const [id, close] of this.pending) {
      clearTimeout(close.timer)
      close.timer = undefined
      if (state === 'closed') this.forget(id, close)
      else if (state === 'open') {
        close.retries = 0
        this.send(id, close)
      }
    }
  }

  send(id: string, close: PendingClose): void {
    if (this.pending.get(id) !== close || close.inFlight || close.timer !== undefined) return
    if (this.held(close.key, id) || this.transport.state === 'closed') {
      this.forget(id, close)
      return
    }
    if (this.transport.state !== 'open') return
    close.attempted = true
    close.inFlight = true
    void this.closeResource(this.transport, id, close.lease?.resourceId).then(
      () => this.forget(id, close),
      (error: unknown) => {
        close.inFlight = false
        if (this.pending.get(id) !== close) return
        if (this.held(close.key, id) || this.transport.state === 'closed') {
          this.forget(id, close)
          return
        }
        if (this.transport.state !== 'open') return
        const delay = RETRY_DELAYS[close.retries++]
        if (delay === undefined) {
          // Keep the intent for the next connection, but never poll forever.
          console.warn('[workspace] close failed; will retry after reconnect', error)
          return
        }
        close.timer = setTimeout(() => {
          close.timer = undefined
          this.send(id, close)
        }, delay)
      },
    )
  }

  forget(id: string, close: PendingClose): void {
    if (this.pending.get(id) !== close) return
    clearTimeout(close.timer)
    this.pending.delete(id)
    if (this.pending.size === 0) {
      this.offState?.()
      this.offState = undefined
    }
  }
}

export function createWorkspaceLeases(closeResource: CloseResource, createId?: () => string) {
  const owners = new WeakMap<Transport, WorkspaceOwnership>()
  return (transport: Transport, key: string) => {
    let owner = owners.get(transport)
    if (!owner) {
      owner = new WorkspaceOwnership(transport, closeResource, createId)
      owners.set(transport, owner)
    }
    return owner.acquire(key)
  }
}
