type MenuTarget = {
  isDestroyed(): boolean
  send(channel: string, message: unknown): void
}

const MAX_PENDING_ACTIONS = 16

/**
 * Holds what was picked in the menus until the page that does it has installed its
 * listener. A new or reloading window accepts IPC before React has subscribed.
 */
export class NativeMenuDispatch<Target extends MenuTarget, Message> {
  readonly #ready = new WeakSet<Target>()
  readonly #pending = new WeakMap<Target, Message[]>()
  readonly #channel: string

  constructor(channel: string) {
    this.#channel = channel
  }

  send(target: Target, message: Message): void {
    if (target.isDestroyed()) return
    if (this.#ready.has(target)) {
      target.send(this.#channel, message)
      return
    }
    const pending = this.#pending.get(target) ?? []
    pending.push(message)
    this.#pending.set(target, pending.slice(-MAX_PENDING_ACTIONS))
  }

  markReady(target: Target): void {
    this.#ready.add(target)
    const pending = this.#pending.get(target)
    this.#pending.delete(target)
    if (target.isDestroyed()) return
    for (const message of pending ?? []) target.send(this.#channel, message)
  }

  /** A navigation replaces the page; actions sent from now on wait for its listener. */
  reset(target: Target): void {
    this.#ready.delete(target)
  }
}
