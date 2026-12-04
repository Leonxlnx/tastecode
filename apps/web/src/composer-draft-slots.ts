import { parseComposerDraft, parseComposerDrafts, type ComposerDraft } from './composer-drafts.js'

/** Every slot is `SLOT_ROOT<owner>/<draft key>`. An owner id holds no `/`; a draft key may. */
const SLOT_ROOT = 'harness.composerDrafts.v2/'
/** In sessionStorage, so a reload keeps the window's id and with it its slots. */
const OWNER_KEY = 'harness.composerDrafts.owner'
const MIGRATION_LOCK = 'harness.composerDrafts.migration'
/** A reloading window's locks may be released a moment after its next page asks for them. */
const ADOPTION_RETRY_MS = 1_000

export type DraftSlotStorage = Pick<
  Storage,
  'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'
>
/** The part of `navigator.locks` the slots use. */
export type DraftSlotLocks = {
  request(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>
}
export type DraftSlotOptions = {
  storage: DraftSlotStorage
  /** Remembers the window's id across a reload. */
  session?: Pick<Storage, 'getItem' | 'setItem'> | undefined
  locks: DraftSlotLocks
  /** The one key every window used to share; imported once, then removed. */
  legacyKey: string
  now?: (() => number) | undefined
  newId?: (() => string) | undefined
}

type Slot = {
  owner: string
  draftKey: string
  savedAt: number
  /** The slot's value in storage, as this window last read or wrote it. */
  raw: string
  draft: ComposerDraft
}
type Change = { key: string; draft: ComposerDraft; raw: string; growth: number }

const slotValue = (savedAt: number, json: string) => `{"savedAt":${savedAt},"draft":${json}}`
/** Whether a slot's value holds this draft, whenever it was saved. */
const holds = (raw: string, json: string) =>
  raw.length > json.length && raw.endsWith(`,"draft":${json}}`)

const restorable = (key: string) => !key.startsWith('pending:')

/**
 * Composer drafts in localStorage, one slot per draft under the window that owns it.
 *
 * The drafts used to be one JSON value under one key. Every save serialized all of them
 * (18 ms with many or large drafts, 300 ms after each pause in typing), and two windows
 * each wrote their whole copy over the other's. Here a save writes only the slots whose
 * draft changed, and a window writes and removes only slots it owns.
 *
 * Ownership is a Web Lock named after the owner id, held until the window goes away;
 * the browser releases it then, also after a crash. At start a window takes the locks
 * that are free (windows that were closed) and owns their slots in place from then on.
 * The slots of a window that is still open stay that window's: this one shows a copy,
 * as it showed the shared value before, and never writes or removes them. A draft it
 * changes gets a slot of its own.
 *
 * Reading is synchronous, because the composer needs its draft for the first render.
 * Locks are not, so ownership settles a moment later and saving waits for it.
 */
export class ComposerDraftSlots {
  readonly #storage: DraftSlotStorage
  readonly #session: DraftSlotOptions['session']
  readonly #locks: DraftSlotLocks
  readonly #legacyKey: string
  readonly #now: () => number
  readonly #newId: () => string
  #owner: string
  /** Owner ids whose lock this window holds: its own and those of closed windows. */
  readonly #held = new Set<string>()
  /** The slots in storage as this window last read or wrote them, by storage key. */
  readonly #slots = new Map<string, Slot>()
  /** Per draft, the object storage holds for it: unchanged while memory holds the same one. */
  readonly #stored = new Map<string, ComposerDraft>()
  /** Per draft, the storage key of the slot this window owns for it. */
  readonly #own = new Map<string, string>()
  /** The shared key's value and drafts as read at start, until the import is settled. */
  #legacy: { raw: string; keys: string[] } | undefined
  /** Releases the migration lock once the imported drafts are in slots, or could not be. */
  #finishImport: (() => void) | undefined
  #ready = false
  #whenReady: Array<() => void> = []

  constructor(options: DraftSlotOptions) {
    this.#storage = options.storage
    this.#session = options.session
    this.#locks = options.locks
    this.#legacyKey = options.legacyKey
    this.#now = options.now ?? Date.now
    this.#newId = options.newId ?? (() => crypto.randomUUID())
    this.#owner = this.#sessionOwner() ?? this.#newId()
  }

  /** True once this window knows which slots it owns. `save` does nothing before. */
  get ready(): boolean {
    return this.#ready
  }

  /** Runs `listener` once ownership is settled: at once when it already is. */
  whenReady(listener: () => void): void {
    if (this.#ready) listener()
    else this.#whenReady.push(listener)
  }

  /**
   * The drafts to start with: this window's own (a reload), else the last saved of any
   * window, and whatever the old shared key still holds. Call once.
   */
  read(): Map<string, ComposerDraft> {
    const drafts = new Map<string, ComposerDraft>()
    try {
      this.#readSlots()
      const shown = new Map<string, Slot>()
      for (const slot of this.#slots.values()) {
        const current = shown.get(slot.draftKey)
        if (!current || this.#outranks(slot, current)) shown.set(slot.draftKey, slot)
      }
      for (const [key, slot] of shown) drafts.set(key, slot.draft)
      // An older build wrote the shared key after the slots existed, or the import was cut
      // short before removing it: either way it is what was saved last.
      const raw = this.#storage.getItem(this.#legacyKey)
      const legacy = parseComposerDrafts(raw)
      for (const [key, draft] of legacy) drafts.set(key, draft)
      if (raw) this.#legacy = { raw, keys: [...legacy.keys()] }
    } catch {
      // With site data blocked every access throws; the window then starts without drafts.
    }
    for (const [key, draft] of drafts) this.#stored.set(key, draft)
    void this.#claim()
    return drafts
  }

  /**
   * Writes the slots of the drafts that changed since the last save and removes the slots
   * of those that are gone; a draft still held as the same object is not even serialized.
   *
   * Storage can refuse a write (the quota is full, say after a pasted log of several MB).
   * Each slot then stands alone: the refused one keeps its saved version, which a failed
   * write never shortens or removes, and the others are saved. Slots that shrink or go
   * are written first to make room, then those that grow, the smallest growth first.
   * Memory keeps every draft, and the next save tries the refused ones again.
   *
   * Drafts `together` names are saved all or none: when one of them is refused, those
   * already written go back to their saved versions. They come before the growth of the
   * others. Returns whether they are saved. Drafts `skip` names are left as stored.
   */
  save(
    drafts: ReadonlyMap<string, ComposerDraft>,
    together: (key: string) => boolean = () => false,
    skip: (key: string) => boolean = () => false,
  ): boolean {
    if (!this.#ready) return false
    const gone: string[] = []
    for (const key of this.#stored.keys()) {
      if (!skip(key) && !(restorable(key) && drafts.has(key))) gone.push(key)
    }
    const changed: Change[] = []
    const savedAt = this.#now()
    for (const [key, draft] of drafts) {
      if (!restorable(key) || skip(key) || this.#stored.get(key) === draft) continue
      const json = JSON.stringify(draft)
      const saved = this.#slots.get(this.#own.get(key) ?? '')?.raw
      if (saved !== undefined && holds(saved, json)) {
        // A new object with the saved content: nothing to write.
        this.#stored.set(key, draft)
        continue
      }
      const raw = slotValue(savedAt, json)
      changed.push({ key, draft, raw, growth: raw.length - (saved?.length ?? 0) })
    }
    changed.sort((left, right) => left.growth - right.growth)

    for (const key of gone) if (!together(key)) this.#remove(key)
    for (const change of changed) {
      if (!together(change.key) && change.growth <= 0) this.#write(change, savedAt)
    }
    const saved = this.#saveTogether(
      gone.filter(together),
      changed.filter((change) => together(change.key)),
      savedAt,
    )
    for (const change of changed) {
      if (!together(change.key) && change.growth > 0) this.#write(change, savedAt)
    }
    this.#settleImport(drafts)
    return saved
  }

  #saveTogether(gone: string[], changed: Change[], savedAt: number): boolean {
    if (gone.length === 0 && changed.length === 0) return true
    const before: Array<{ storageKey: string; raw: string | null }> = []
    const records = new Map(this.#slots)
    const own = new Map(this.#own)
    const stored = new Map(this.#stored)
    const keep = (key: string) => {
      const storageKey = this.#own.get(key)
      before.push(
        storageKey === undefined
          ? { storageKey: this.#slotKey(key), raw: null }
          : { storageKey, raw: this.#slots.get(storageKey)?.raw ?? null },
      )
    }
    try {
      for (const key of gone) {
        keep(key)
        if (!this.#remove(key)) throw new Error('storage kept the slot')
      }
      for (const change of changed) {
        keep(change.key)
        if (!this.#write(change, savedAt)) throw new Error('storage refused the slot')
      }
      return true
    } catch {
      // Back to the pair that matched: the last one touched first.
      for (const { storageKey, raw } of before.reverse()) {
        try {
          if (raw === null) this.#storage.removeItem(storageKey)
          else this.#storage.setItem(storageKey, raw)
        } catch {
          // The saved version fitted a moment ago; nothing more can be done here.
        }
      }
      for (const [map, copy] of [
        [this.#slots, records],
        [this.#own, own],
        [this.#stored, stored],
      ] as Array<[Map<string, unknown>, Map<string, unknown>]>) {
        map.clear()
        for (const [key, value] of copy) map.set(key, value)
      }
      return false
    }
  }

  #slotKey(draftKey: string): string {
    return `${SLOT_ROOT}${this.#owner}/${draftKey}`
  }

  #write({ key, draft, raw }: Change, savedAt: number): boolean {
    const storageKey = this.#own.get(key) ?? this.#slotKey(key)
    try {
      this.#storage.setItem(storageKey, raw)
    } catch {
      return false
    }
    this.#slots.set(storageKey, {
      owner: storageKey.slice(SLOT_ROOT.length, storageKey.indexOf('/', SLOT_ROOT.length)),
      draftKey: key,
      savedAt,
      raw,
      draft,
    })
    this.#own.set(key, storageKey)
    this.#stored.set(key, draft)
    return true
  }

  /** Forgets a draft that is gone. Only a slot this window owns leaves storage. */
  #remove(key: string): boolean {
    const storageKey = this.#own.get(key)
    if (storageKey !== undefined) {
      try {
        this.#storage.removeItem(storageKey)
      } catch {
        return false
      }
      this.#slots.delete(storageKey)
      this.#own.delete(key)
    }
    this.#stored.delete(key)
    return true
  }

  #sessionOwner(): string | undefined {
    try {
      return this.#session?.getItem(OWNER_KEY) || undefined
    } catch {
      return undefined
    }
  }

  #readSlots(): void {
    const keys: string[] = []
    for (let index = 0; index < this.#storage.length; index += 1) {
      const key = this.#storage.key(index)
      if (key?.startsWith(SLOT_ROOT)) keys.push(key)
    }
    for (const storageKey of keys) {
      const split = storageKey.indexOf('/', SLOT_ROOT.length)
      const raw = this.#storage.getItem(storageKey)
      const parsed = split > SLOT_ROOT.length && raw ? parseSlot(raw) : undefined
      if (!parsed) continue
      this.#slots.set(storageKey, {
        owner: storageKey.slice(SLOT_ROOT.length, split),
        draftKey: storageKey.slice(split + 1),
        savedAt: parsed.savedAt,
        raw: raw!,
        draft: parsed.draft,
      })
    }
  }

  /** Of two slots for one draft: this window's own, else the one saved last. */
  #outranks(slot: Slot, other: Slot): boolean {
    if ((slot.owner === this.#owner) !== (other.owner === this.#owner))
      return slot.owner === this.#owner
    return slot.savedAt > other.savedAt
  }

  /** Resolves true when this window now holds the lock, until it goes away. */
  #hold(name: string, whenUnknown: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        this.#locks
          .request(SLOT_ROOT + name, { ifAvailable: true }, (lock) => {
            resolve(Boolean(lock))
            // Never settles: the browser releases the lock with the window.
            if (lock) return new Promise<void>(() => undefined)
          })
          .catch(() => resolve(whenUnknown))
      } catch {
        resolve(whenUnknown)
      }
    })
  }

  async #claim(): Promise<void> {
    try {
      // A reload keeps its id. A duplicated tab copied it, finds the lock taken by the
      // original, and takes a new one. Without working locks the window still has to save.
      while (!(await this.#hold(this.#owner, true))) this.#owner = this.#newId()
      this.#held.add(this.#owner)
      try {
        this.#session?.setItem(OWNER_KEY, this.#owner)
      } catch {
        // The id then lasts until the reload, and the next start adopts its slots.
      }
      if (await this.#adopt()) setTimeout(() => void this.#adopt(true), ADOPTION_RETRY_MS)
      await this.#import()
    } finally {
      this.#ready = true
      for (const listener of this.#whenReady.splice(0)) listener()
    }
  }

  /**
   * Takes the slots of every window that is gone. Returns whether some owner still
   * holds its lock, which a window that is open does for as long as it lives. `late`
   * is the second look: an owner that went since the start may have saved after this
   * window read its slots, and such a slot is left for the next start.
   */
  async #adopt(late = false): Promise<boolean> {
    let live = false
    const owners = new Set([...this.#slots.values()].map((slot) => slot.owner))
    for (const owner of owners) {
      if (this.#held.has(owner)) continue
      if (await this.#hold(owner, false)) this.#held.add(owner)
      else live = true
    }
    for (const [storageKey, slot] of this.#slots) {
      if (!this.#held.has(slot.owner) || this.#own.get(slot.draftKey) === storageKey) continue
      try {
        if (late && this.#storage.getItem(storageKey) !== slot.raw) continue
        // The slot whose draft this window started with is the one it keeps writing. Any
        // other one it owns lost to a newer save, or its draft was changed or cleared here
        // since; left in storage it would come back on a later start.
        if (!this.#own.has(slot.draftKey) && this.#stored.get(slot.draftKey) === slot.draft) {
          this.#own.set(slot.draftKey, storageKey)
          continue
        }
        this.#storage.removeItem(storageKey)
        this.#slots.delete(storageKey)
      } catch {
        // It stays for the next start to settle.
      }
    }
    return live
  }

  /**
   * The old shared key becomes this window's drafts, once, under a lock so two windows
   * starting together do not both import it. The key is removed only after the save that
   * follows has every one of its drafts in a slot.
   */
  #import(): Promise<void> {
    const legacy = this.#legacy
    if (!legacy) return Promise.resolve()
    return new Promise((resolve) => {
      const start = (lock: unknown) => {
        let current: string | null = null
        try {
          current = this.#storage.getItem(this.#legacyKey)
        } catch {
          // Unreadable now: the next start tries again.
        }
        if (!lock || current !== legacy.raw) {
          this.#legacy = undefined
          resolve()
          return
        }
        // No longer a copy of what another window saved: these are written as its own.
        for (const key of legacy.keys) this.#stored.delete(key)
        const done = new Promise<void>((release) => {
          this.#finishImport = release
        })
        resolve()
        return done
      }
      try {
        this.#locks.request(MIGRATION_LOCK, { ifAvailable: true }, start).catch(() => resolve())
      } catch {
        this.#legacy = undefined
        resolve()
      }
    })
  }

  #settleImport(drafts: ReadonlyMap<string, ComposerDraft>): void {
    const legacy = this.#legacy
    const finish = this.#finishImport
    if (!legacy || !finish) return
    this.#legacy = undefined
    this.#finishImport = undefined
    try {
      // A draft the user cleared since needs no slot; one storage refused keeps the key,
      // so the next start imports it again.
      const kept = legacy.keys.every(
        (key) => !drafts.has(key) || !restorable(key) || this.#stored.get(key) === drafts.get(key),
      )
      if (kept && this.#storage.getItem(this.#legacyKey) === legacy.raw)
        this.#storage.removeItem(this.#legacyKey)
    } catch {
      // The key stays, and with it the next start's import.
    } finally {
      finish()
    }
  }
}

function parseSlot(raw: string): { savedAt: number; draft: ComposerDraft } | undefined {
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return undefined
    const { savedAt, draft } = value as { savedAt?: unknown; draft?: unknown }
    const parsed = parseComposerDraft(draft)
    return parsed && typeof savedAt === 'number' ? { savedAt, draft: parsed } : undefined
  } catch {
    return undefined
  }
}

/**
 * The slots for this window, or undefined where they cannot work: without Web Locks
 * (tests, old environments) or with site data blocked. The caller then keeps the one
 * shared key.
 */
export function openComposerDraftSlots(legacyKey: string): ComposerDraftSlots | undefined {
  try {
    const locks = globalThis.navigator?.locks
    if (!locks) return undefined
    return new ComposerDraftSlots({
      storage: globalThis.localStorage,
      session: globalThis.sessionStorage,
      locks,
      legacyKey,
    })
  } catch {
    return undefined
  }
}
