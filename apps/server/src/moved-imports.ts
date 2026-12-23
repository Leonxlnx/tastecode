/** The key `importedEvents` gives the row a read of a saved session begins with. */
export const READ_START_KEY = 'thread'

/** A row a chat imported. Only the rows a read begins with name the `provider` they came from. */
export type ImportedRow = {
  seq: number
  key: string
  active: boolean
  provider?: string | undefined
}

/**
 * Sorts out what is hidden in a chat that a build up to 0.5.1 moved to another provider. The
 * first read of its new session took every row of the session it had left out of the chat, and
 * marked them exactly like rows a later read of the same session had replaced.
 *
 * The rows themselves tell the two apart. A read that takes entries away always stores its
 * beginning again, with the provider it read. So a row that was still shown when the next
 * provider's session was read has no such beginning after it but that provider's:
 *
 * - `hidden`: the newest row of its entry, taken out by the first read of another provider.
 * - `replaced`: the same session brought a newer row for the entry.
 *
 * Everything else is left alone: a read of the same session may have taken it out for good, or
 * the chat moved between two accounts of one provider, whose session can hold a copy of it.
 */
export class HiddenImports {
  readonly hidden: number[] = []
  readonly replaced: number[] = []
  /** Rows since the last beginning, going back; the beginning before them says whose they are. */
  #read: ImportedRow[] = []
  #newerProvider: string | undefined
  /** Entries of the provider being looked at that a newer row holds. */
  #newer = new Set<string>()

  /** Takes a chat's imported rows one by one, the newest first. */
  add(row: ImportedRow): void {
    if (row.key !== READ_START_KEY) {
      this.#read.push(row)
      return
    }
    const known = row.provider !== undefined && this.#newerProvider !== undefined
    const left = known && row.provider !== this.#newerProvider
    if (!known || left) this.#newer = new Set()
    for (const { seq, key, active } of this.#read) {
      if (this.#newer.has(key)) {
        if (!active) this.replaced.push(seq)
        continue
      }
      this.#newer.add(key)
      if (left && !active) this.hidden.push(seq)
    }
    this.#read = []
    this.#newerProvider = row.provider
  }
}
