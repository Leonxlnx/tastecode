/**
 * Holds the app's OS notifications back while an agent uses the computer. Windows draws a
 * notification in its own process, so the cover over the app's windows in the agent's
 * screenshots does not reach it, and a notification names a chat. Held ones show, in order,
 * as soon as the computer is free again (at most the newest MOST_HELD); one closed meanwhile
 * never shows.
 */
export type HeldNotification = { close: () => void }

type Entry = {
  show: () => HeldNotification | undefined
  shown: HeldNotification | undefined
  closed: boolean
}

/**
 * The most held at once. Each is a chat that finished or needs you while the pill was up; past
 * this many the oldest give way, so a long hold cannot pile them up without end.
 */
export const MOST_HELD = 20

export class ToastHold {
  #held = false
  #queue: Entry[] = []

  /** Whether one shown now would wait. */
  get held(): boolean {
    return this.#held
  }

  /** True while the computer-use pill is up. */
  setHeld(held: boolean): void {
    this.#held = held
    if (held) return
    const queue = this.#queue
    this.#queue = []
    for (const entry of queue) {
      if (entry.closed) continue
      // One that cannot be shown must not keep the ones after it from showing.
      try {
        entry.shown = entry.show()
      } catch {
        entry.shown = undefined
      }
    }
  }

  /** Shows now, or once the computer is free; the handle closes it either way. */
  show(show: () => HeldNotification | undefined): HeldNotification | undefined {
    if (!this.#held) return show()
    const entry: Entry = { show, shown: undefined, closed: false }
    this.#queue.push(entry)
    if (this.#queue.length > MOST_HELD) this.#queue.splice(0, this.#queue.length - MOST_HELD)
    return {
      close: () => {
        entry.closed = true
        entry.shown?.close()
      },
    }
  }
}
