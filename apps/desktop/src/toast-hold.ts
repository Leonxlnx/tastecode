/**
 * Holds the app's OS notifications back while an agent uses the computer. Windows draws a
 * notification in its own process, so the cover over the app's windows in the agent's
 * screenshots does not reach it, and a notification names a chat. Held ones show, in order,
 * as soon as the computer is free again; one closed meanwhile never shows.
 */
export type HeldNotification = { close: () => void }

type Entry = {
  show: () => HeldNotification | undefined
  shown: HeldNotification | undefined
  closed: boolean
}

export class ToastHold {
  #held = false
  #queue: Entry[] = []

  /** True while the computer-use pill is up. */
  setHeld(held: boolean): void {
    this.#held = held
    if (held) return
    const queue = this.#queue
    this.#queue = []
    for (const entry of queue) if (!entry.closed) entry.shown = entry.show()
  }

  /** Shows now, or once the computer is free; the handle closes it either way. */
  show(show: () => HeldNotification | undefined): HeldNotification | undefined {
    if (!this.#held) return show()
    const entry: Entry = { show, shown: undefined, closed: false }
    this.#queue.push(entry)
    return {
      close: () => {
        entry.closed = true
        entry.shown?.close()
      },
    }
  }
}
