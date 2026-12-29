import type { TerminalSize } from '@harness/contracts'
import type { PushSocket } from './push-bus.js'
import type { TerminalStatus } from './terminal.js'

type Tab = {
  terminalId: string
  name: string
  run?: string
  folder: string
  key: string
  size: TerminalSize
  viewers: Map<PushSocket, TerminalSize | undefined>
  deviceId?: string
  closing?: boolean
  running: boolean
}

type Open = TerminalSize & {
  folder: string
  owner: string
  terminalKey?: string | undefined
  script?: { name: string; run: string } | undefined
}

/** Only shells explicitly opened in a workspace enter this directory. Provider
 * jobs (sign-in, install, limit reset) also have PTY ids, but never a tab here. */
export class TerminalViews {
  private tabs = new Map<string, Tab>()
  private ended: string[] = []

  constructor(
    private resizePty: (id: string, columns: number, rows: number) => void,
    private notify: (socket: PushSocket, id: string, size: TerminalSize) => void,
    private restricted: ReadonlySet<string>,
    private changed: () => void = () => {},
  ) {}

  open(socket: PushSocket, p: Open, start: () => string) {
    const key = JSON.stringify([p.owner, p.terminalKey, p.script?.run])
    // TerminalManager.open resizes an existing shell. A phone attaching to it
    // must not change its geometry even briefly, before the first watch.
    for (const tab of this.tabs.values()) {
      if (tab.running && !tab.closing && tab.key === key) {
        if (!socket.terminalWatches) this.resize(socket, tab.terminalId, p)
        return tab.terminalId
      }
    }
    const { deviceId } = socket
    if (deviceId) {
      const live = [...this.tabs.values()].filter((tab) => tab.running && tab.deviceId)
      if (live.length >= 24 || live.filter((tab) => tab.deviceId === deviceId).length >= 8)
        throw new Error('Close a terminal on a phone before you open another one.')
    }
    const terminalId = start()
    const size = { columns: p.columns, rows: p.rows }
    const viewers = new Map<PushSocket, TerminalSize | undefined>()
    if (!socket.terminalWatches) viewers.set(socket, size)
    const names = new Set(this.list(p.folder).map((tab) => tab.name))
    let n = 1
    while (names.has('Shell ' + n)) n++
    this.tabs.set(terminalId, {
      ...(deviceId ? { deviceId } : {}),
      terminalId,
      size,
      key,
      folder: p.folder,
      viewers,
      running: true,
      name: p.script?.name ?? 'Shell ' + n,
      ...(p.script ? { run: p.script.run } : {}),
    })
    if (deviceId) this.changed()
    return terminalId
  }

  startedBy(deviceId: string) {
    return [...this.tabs.values()].filter(
      (tab) => tab.running && !tab.closing && tab.deviceId === deviceId,
    )
  }

  closing(id: string) {
    const tab = this.tabs.get(id)
    if (!tab?.running) return
    tab.closing = true
    if (tab.deviceId) this.changed()
  }

  list(folder: string, viewer?: { id: string; nameOf: (id: string) => string | undefined }) {
    return [...this.tabs.values()]
      .filter(
        (tab) =>
          tab.folder === folder &&
          tab.running &&
          !tab.closing &&
          !this.restricted.has(tab.terminalId),
      )
      .map(({ terminalId, name, running, run, deviceId }) => ({
        ...(viewer && {
          openedOn: !deviceId
            ? { kind: 'computer' as const }
            : deviceId === viewer.id
              ? { kind: 'here' as const }
              : { kind: 'phone' as const, name: viewer.nameOf(deviceId) },
        }),
        terminalId,
        name,
        running,
        ...(run ? { run } : {}),
      }))
  }

  known(id: string, deviceId?: string) {
    const tab = this.tabs.get(id)
    // An empty folder denotes a provider setup job, never a project tab.
    return (
      !!tab && !this.restricted.has(id) && (!deviceId || !!tab.folder || tab.deviceId === deviceId)
    )
  }

  watch(socket: PushSocket, id: string, snapshot: () => TerminalStatus) {
    const tab = this.tabs.get(id)
    if (!tab || !this.known(id, socket.deviceId)) throw new Error('This terminal is not available.')
    if (socket.deviceId && !tab.viewers.has(socket)) {
      let watches = 0
      for (const current of this.tabs.values())
        for (const viewer of current.viewers.keys())
          if (viewer.deviceId === socket.deviceId && ++watches >= 16)
            throw Error('Close a terminal view before watching another.')
    }
    // status() flushes the PTY synchronously. Subscribe after the flush in the
    // same turn: everything through that offset is in the reply and nowhere else.
    const status = snapshot()
    if (status.status === 'running' && socket.readyState === socket.OPEN) {
      if (!tab.viewers.has(socket)) tab.viewers.set(socket, undefined)
      socket.terminalWatches?.add(id)
    }
    return { ...status, ...tab.size }
  }

  resize(socket: PushSocket, id: string, requested: TerminalSize) {
    const tab = this.tabs.get(id)
    const size = { columns: requested.columns, rows: requested.rows }
    if (!tab?.running) {
      if (!socket.terminalWatches) this.resizePty(id, size.columns, size.rows)
      return
    }
    if (socket.terminalWatches && !tab.viewers.has(socket)) return
    tab.viewers.set(socket, size)
    if (socket.terminalWatches && tab.viewers.size > 1) {
      this.notify(socket, id, tab.size)
      return
    }
    this.apply(tab, size)
  }

  private apply(tab: Tab, size: TerminalSize) {
    this.resizePty(tab.terminalId, size.columns, size.rows)
    tab.size = size
    for (const socket of tab.viewers.keys()) {
      if (socket.terminalWatches) this.notify(socket, tab.terminalId, size)
    }
  }

  unwatch(socket: PushSocket, id: string) {
    socket.terminalWatches?.delete(id)
    const tab = this.tabs.get(id)
    if (!tab?.viewers.delete(socket) || tab.viewers.size !== 1) return
    const only = tab.viewers.entries().next().value
    if (!only?.[0].terminalWatches || !only[1]) return
    // A window leaving hands geometry back to the remaining phone. The
    // PTY can have started closing in the same socket teardown.
    try {
      this.apply(tab, only[1])
    } catch {
      /* Its exit will end the watch. */
    }
  }

  disconnect(socket: PushSocket) {
    for (const id of this.tabs.keys()) this.unwatch(socket, id)
  }

  exited(id: string) {
    const tab = this.tabs.get(id)
    if (!tab) return
    for (const socket of tab.viewers.keys()) socket.terminalWatches?.delete(id)
    tab.viewers.clear()
    tab.running = false
    if (tab.deviceId && !tab.closing) this.changed()
    // Retain scope for recovery of an exit missed offline, bounded like the PTY tail.
    this.ended.push(id)
    if (this.ended.length > 64) this.tabs.delete(this.ended.shift()!)
  }
}
