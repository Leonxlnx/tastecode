import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { staysOnThisComputerSync } from '@harness/proc/network-links'

/** Identify the checkout, not the shared Git object directory of its worktrees. */
export function canonicalCheckoutRoot(directory: string): string {
  let resolved = path.resolve(directory)
  for (let ancestor = resolved; ; ancestor = path.dirname(ancestor)) {
    if (existsSync(ancestor)) {
      resolved = path.resolve(realpathSync(ancestor), path.relative(ancestor, resolved))
      break
    }
    if (path.dirname(ancestor) === ancestor) break
  }
  for (let current = resolved; ; current = path.dirname(current)) {
    if (holdsRepository(current)) return current
    if (path.dirname(current) === current) return resolved
  }
}

/**
 * Whether a folder has a `.git`. One that is a link to another computer counts too, and is not
 * followed: git is not started there either (git.ts), and a folder above is not asked instead.
 */
function holdsRepository(folder: string): boolean {
  const dotGit = path.join(folder, '.git')
  try {
    return !staysOnThisComputerSync(dotGit, folder) || existsSync(dotGit)
  } catch {
    return false
  }
}

/** Turns may share a checkout; replacing files requires exclusive access. */
export class CheckoutAccess {
  #writers = new Map<string, Set<string>>()
  #exclusive = new Set<string>()
  /** For each owner's current or last turn: the other writers that shared its checkout. */
  #coWriters = new Map<string, Set<string>>()
  #reads = new Map<string, Set<Promise<unknown>>>()

  beginTurn(directory: string, owner: string): void {
    const root = canonicalCheckoutRoot(directory)
    if (this.#exclusive.has(root))
      throw new Error('cannot start a turn while this checkout is being restored or switched')
    const owners = this.#writers.get(root) ?? new Set<string>()
    this.#coWriters.set(owner, new Set())
    owners.add(owner)
    this.#meet(owners, owner)
    this.#writers.set(root, owners)
  }

  /**
   * The other writers that worked in this owner's checkout at any point since
   * its turn began. Its files may then hold their changes too.
   */
  coWritersSinceBegin(owner: string): ReadonlySet<string> {
    return this.#coWriters.get(owner) ?? new Set()
  }

  /** The other writers in this owner's checkout now; none once its own turn is over. */
  writersBeside(owner: string): string[] {
    for (const owners of this.#writers.values())
      if (owners.has(owner)) return [...owners].filter((other) => other !== owner)
    return []
  }

  isWriting(owner: string): boolean {
    for (const owners of this.#writers.values()) if (owners.has(owner)) return true
    return false
  }

  /** Transfer an in-flight start's guard to the process that still must stop. */
  retainStopping(directory: string, owner: string): void {
    const root = canonicalCheckoutRoot(directory)
    const owners = this.#writers.get(root) ?? new Set<string>()
    owners.add(owner)
    this.#meet(owners, owner)
    this.#writers.set(root, owners)
  }

  /** `owner` and every other writer in `owners` now share a checkout. */
  #meet(owners: ReadonlySet<string>, owner: string): void {
    for (const other of owners) {
      if (other === owner) continue
      this.#coWriterSet(owner).add(other)
      this.#coWriterSet(other).add(owner)
    }
  }

  #coWriterSet(owner: string): Set<string> {
    let set = this.#coWriters.get(owner)
    if (!set) {
      set = new Set()
      this.#coWriters.set(owner, set)
    }
    return set
  }

  endTurn(owner: string): void {
    for (const [root, owners] of this.#writers) {
      owners.delete(owner)
      if (owners.size === 0) this.#writers.delete(root)
    }
  }

  /**
   * The server itself reads the checkout's files for a moment, with nobody waiting for it.
   * Windows replaces and removes no file while git has it open, so `exclusive` waits for it.
   */
  reading(directory: string, read: Promise<unknown>): void {
    const root = canonicalCheckoutRoot(directory)
    const reads = this.#reads.get(root) ?? new Set<Promise<unknown>>()
    reads.add(read)
    this.#reads.set(root, reads)
    const over = () => {
      reads.delete(read)
      if (reads.size === 0 && this.#reads.get(root) === reads) this.#reads.delete(root)
    }
    void read.then(over, over)
  }

  async exclusive<T>(directory: string, operation: () => Promise<T>): Promise<T> {
    const root = canonicalCheckoutRoot(directory)
    if (this.#exclusive.has(root))
      throw new Error('another restore or branch switch is running in this checkout')
    if (this.#writers.get(root)?.size)
      throw new Error(
        'Chats are still working in this folder. Wait for them to finish or stop them, then try again.',
      )
    this.#exclusive.add(root)
    try {
      const reads = this.#reads.get(root)
      if (reads) await Promise.allSettled(reads)
      return await operation()
    } finally {
      this.#exclusive.delete(root)
    }
  }
}
