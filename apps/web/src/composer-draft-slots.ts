import {
  joinedComposerDraft,
  parseComposerDraft,
  parseComposerDrafts,
  type ComposerDraft,
} from './composer-drafts.js'

/** Every slot is `SLOT_ROOT<owner>/<draft key>`. An owner id holds no `/`; a draft key may. */
const SLOT_ROOT = 'harness.composerDrafts.v2/'
const MIGRATION_LOCK = 'harness.composerDrafts.migration'
const LOCK_TIMEOUT_MS = 2_000
/** How often a save looks again whether a window that was open at the start has gone. */
const ADOPTION_RETRY_MS = 5_000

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
  locks: DraftSlotLocks
  /** The one key every window used to share; imported once, then removed. */
  legacyKey: string
  now?: (() => number) | undefined
  newId?: (() => string) | undefined
  retryAdoptionMs?: number | undefined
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

const restorable = (key: string) => !key.startsWith('pending:')
const slotValue = (savedAt: number, json: string) => `{"savedAt":${savedAt},"draft":${json}}`
/** Whether a slot's value holds this draft, whenever it was saved. */
const holds = (raw: string, json: string) =>
  raw.length > json.length && raw.endsWith(`,"draft":${json}}`)

/**
 * Composer drafts in localStorage, one slot per draft under the window that owns it.
 *
 * The drafts used to be one JSON value under one key. Every save serialized all of them
 * (14 to 18 ms with many or large drafts, 300 ms after each pause in typing), and two
 * windows each wrote their whole copy over the other's. Here a save writes only the slots
 * whose draft changed, and a window writes and removes only slots it owns.
 *
 * Ownership is a Web Lock named after the owner id, held until the window goes away;
 * the browser releases it then, also after a crash. A window takes the locks that are
 * free (windows that were closed) and owns their slots in place from then on. The slots
 * of a window that is still open stay that window's: this one shows a copy, as it showed
 * the shared value before, and never writes or removes them. A draft it changes gets a
 * slot of its own. Of two slots for one draft the one saved last counts, as the last
 * write of the shared value did.
 *
 * Reading is synchronous, because the composer needs its draft for the first render.
 * Locks are not, so ownership settles a moment after `claim` and saving waits for it.
 */
export class ComposerDraftSlots {
  readonly #storage: DraftSlotStorage
  readonly #locks: DraftSlotLocks
  readonly #legacyKey: string
  readonly #now: () => number
  readonly #newId: () => string
  readonly #retryAdoptionMs: number
  #owner: string
  /** Owner ids whose lock this window holds: its own and those of closed windows. */
  readonly #held = new Set<string>()
  /** The lock manager refuses to work, so no window can show that it is open. */
  #lockless = false
  /** The slots in storage as this window last read or wrote them, by storage key. */
  readonly #slots = new Map<string, Slot>()
  /** Per draft, the object storage holds for it: unchanged while memory holds the same one. */
  readonly #stored = new Map<string, ComposerDraft>()
  /** Per draft, the storage key of the slot this window owns for it. */
  readonly #own = new Map<string, string>()
  /** The shared key's value and drafts, while some of them are not in a slot yet. */
  #legacy: { raw: string; drafts: Map<string, ComposerDraft> } | undefined
  /** Set while this window imports the shared key; releases the migration lock. */
  #finishImport: (() => void) | undefined
  #claimed = false
  #ready = false
  #whenReady: Array<() => void> = []
  /** Some slot read at the start belongs to a window that was still open when last asked. */
  #othersOpen = false
  #adopting = false
  #adoptedAt = 0

  constructor(options: DraftSlotOptions) {
    this.#storage = options.storage
    this.#locks = options.locks
    this.#legacyKey = options.legacyKey
    this.#now = options.now ?? Date.now
    this.#newId = options.newId ?? (() => crypto.randomUUID())
    this.#retryAdoptionMs = options.retryAdoptionMs ?? ADOPTION_RETRY_MS
    this.#owner = this.#newId()
  }

  /** True once this window knows which slots it owns. `save` writes nothing before. */
  get ready(): boolean {
    return this.#ready
  }

  /** Runs `listener` once ownership is settled: at once when it already is. */
  whenReady(listener: () => void): void {
    if (this.#ready) listener()
    else this.#whenReady.push(listener)
  }

  /**
   * The drafts to start with: the last saved of any window, and whatever the old shared
   * key still holds, behind a slot's draft for the same chat. Takes nothing and writes
   * nothing, so a caller React discards after a doubled render leaves no trace.
   */
  read(): Map<string, ComposerDraft> {
    const drafts = new Map<string, ComposerDraft>()
    try {
      this.#readSlots()
      const shown = new Map<string, Slot>()
      for (const slot of this.#slots.values()) {
        const current = shown.get(slot.draftKey)
        if (!current || slot.savedAt > current.savedAt) shown.set(slot.draftKey, slot)
      }
      for (const [key, slot] of shown) {
        drafts.set(key, slot.draft)
        this.#stored.set(key, slot.draft)
      }
      // What the shared key still holds is not in a slot yet: the import moves a draft
      // out of it once its slot is written. An older build may also have written it since.
      const raw = this.#storage.getItem(this.#legacyKey)
      const legacy = parseComposerDrafts(raw)
      for (const [key, draft] of legacy) {
        const slot = shown.get(key)
        if (slot && holds(slot.raw, JSON.stringify(draft))) continue
        // An older build wrote a draft this build also keeps in a slot: neither is dropped.
        // The slot stays the stored version, so it is adopted and kept until the joined
        // draft is written over it.
        drafts.set(key, slot ? joinedComposerDraft(slot.draft, draft) : draft)
        if (!slot) this.#stored.set(key, draft)
      }
      if (raw) this.#legacy = { raw, drafts: legacy }
    } catch {
      // With site data blocked every access throws; the window then starts without drafts.
    }
    return drafts
  }

  /**
   * Starts taking ownership: this window's id, the slots of closed windows, the shared
   * key. Call it from the mounted app, after `read`; calling it again does nothing.
   */
  claim(): void {
    if (this.#claimed) return
    this.#claimed = true
    void this.#claim()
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
    if (!this.#ready) {
      // Whoever saves is the mounted app; `whenReady` brings it back.
      this.claim()
      return false
    }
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
    // A draft left as stored, or one of a group that is not saved, keeps its stored version.
    this.#continueImport(drafts, (key) => skip(key) || (!saved && together(key)))
    this.#adoptAgain()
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
    const all = (): boolean => {
      for (const key of gone) {
        keep(key)
        if (!this.#remove(key)) return false
      }
      for (const change of changed) {
        keep(change.key)
        if (!this.#write(change, savedAt)) return false
      }
      return true
    }
    if (all()) return true
    // Back to the pair that matched: the last one touched first.
    for (const { storageKey, raw } of before.reverse()) {
      try {
        if (raw === null) this.#storage.removeItem(storageKey)
        else this.#storage.setItem(storageKey, raw)
      } catch {
        // The saved version fitted a moment ago; nothing more can be done here.
      }
    }
    restore(this.#slots, records)
    restore(this.#own, own)
    restore(this.#stored, stored)
    return false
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
      if (!raw || !parsed) continue
      this.#slots.set(storageKey, {
        owner: storageKey.slice(SLOT_ROOT.length, split),
        draftKey: storageKey.slice(split + 1),
        savedAt: parsed.savedAt,
        raw,
        draft: parsed.draft,
      })
    }
  }

  /**
   * A granted lock stays held until the returned function is called or the window closes.
   * False means another window holds it. Undefined means the lock service failed to answer.
   */
  #hold(name: string): Promise<(() => void) | false | undefined> {
    return new Promise((resolve) => {
      let abandoned = false
      const unavailable = () => {
        abandoned = true
        clearTimeout(timeout)
        resolve(undefined)
      }
      const timeout = setTimeout(unavailable, LOCK_TIMEOUT_MS)
      try {
        this.#locks
          .request(name, { ifAvailable: true }, (lock) => {
            // Returning immediately releases a grant that arrived after the timeout.
            if (abandoned) return
            clearTimeout(timeout)
            if (!lock) {
              resolve(false)
              return
            }
            return new Promise<void>((release) => resolve(release))
          })
          .catch(unavailable)
      } catch {
        unavailable()
      }
    })
  }

  async #claim(): Promise<void> {
    try {
      let held = await this.#hold(SLOT_ROOT + this.#owner)
      while (held === false) {
        this.#owner = this.#newId()
        held = await this.#hold(SLOT_ROOT + this.#owner)
      }
      // Without a working lock manager every window owns every slot, as each wrote the
      // whole shared value before: the window still has to save, and a draft it sent
      // must not come back from a slot nobody may remove.
      this.#lockless = held === undefined
      this.#held.add(this.#owner)
      this.#othersOpen = await this.#adopt(false)
      this.#adoptedAt = Date.now()
      await this.#import()
    } finally {
      this.#ready = true
      for (const listener of this.#whenReady.splice(0)) listener()
    }
  }

  /**
   * Takes the slots of every window that is gone. Returns whether some owner still
   * holds its lock, which a window that is open does for as long as it lives. `again`
   * is a later look: an owner that went since the start may have saved after this
   * window read its slots, and such a slot is left for the next start.
   */
  async #adopt(again: boolean): Promise<boolean> {
    let open = false
    const owners = new Set([...this.#slots.values()].map((slot) => slot.owner))
    for (const owner of owners) {
      if (this.#held.has(owner)) continue
      if (this.#lockless || (await this.#hold(SLOT_ROOT + owner))) this.#held.add(owner)
      else open = true
    }
    for (const [storageKey, slot] of this.#slots) {
      if (!this.#held.has(slot.owner) || this.#own.get(slot.draftKey) === storageKey) continue
      try {
        if (again && this.#storage.getItem(storageKey) !== slot.raw) continue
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
    return open
  }

  /**
   * A window that was open at the start may have closed, and a reloaded window's old
   * locks may have been released a moment after its new page asked for them. Their slots
   * are taken at a later save, so a draft sent here does not come back from one of them.
   */
  #adoptAgain(): void {
    if (!this.#othersOpen || this.#adopting) return
    if (Date.now() - this.#adoptedAt < this.#retryAdoptionMs) return
    this.#adopting = true
    void this.#adopt(true)
      .then((open) => {
        this.#othersOpen = open
      })
      .finally(() => {
        this.#adopting = false
        this.#adoptedAt = Date.now()
      })
  }

  /**
   * The old shared key becomes this window's drafts, under a lock so two windows starting
   * together do not both import it. The saves that follow move its drafts into slots.
   */
  async #import(): Promise<void> {
    const legacy = this.#legacy
    if (!legacy) return
    const release = this.#lockless ? undefined : await this.#hold(MIGRATION_LOCK)
    let current: string | null = null
    try {
      current = this.#storage.getItem(this.#legacyKey)
    } catch {
      // Unreadable now: the next start tries again.
    }
    if (release === false || current !== legacy.raw) {
      // Another window imports it, or already has: here its drafts stay copies.
      if (release) release()
      this.#legacy = undefined
      return
    }
    // A draft whose slot this window adopted keeps that slot as its stored version: a save
    // writes the joined draft over it, and removes it when the draft is sent or moved.
    for (const key of legacy.drafts.keys()) if (!this.#own.has(key)) this.#stored.delete(key)
    // A lockless import still finishes once all its drafts have reached storage.
    this.#finishImport = release ?? (() => undefined)
  }

  /**
   * After a save: a draft of the shared key that is in a slot now, or that the user
   * cleared, leaves the key; the key goes with its last draft. A draft storage refused
   * stays in the key with its saved version until a later save gets it into a slot.
   * Leaving the whole key until all fitted would keep two copies of every draft, and at
   * the next start the key's old versions would count over newer slots. A draft `kept`
   * names stays in the key as it is, also when memory moved it to another chat.
   */
  #continueImport(
    drafts: ReadonlyMap<string, ComposerDraft>,
    kept: (key: string) => boolean,
  ): void {
    const legacy = this.#legacy
    if (!legacy || !this.#finishImport) return
    const left = new Map<string, ComposerDraft>()
    for (const [key, saved] of legacy.drafts) {
      // The import forgot what was stored for these drafts, so a stored draft means: its
      // slot was written since. A slot that held it before may not hold all of it.
      const draft = drafts.get(key)
      if (restorable(key) && (kept(key) || (draft && this.#stored.get(key) !== draft)))
        left.set(key, saved)
    }
    if (left.size > 0 && left.size === legacy.drafts.size) return
    try {
      if (this.#storage.getItem(this.#legacyKey) !== legacy.raw) {
        // An older build wrote it meanwhile; the next start reads what it holds then.
        left.clear()
      } else if (left.size === 0) {
        this.#storage.removeItem(this.#legacyKey)
      } else {
        const raw = JSON.stringify(Object.fromEntries(left))
        this.#storage.setItem(this.#legacyKey, raw)
        this.#legacy = { raw, drafts: left }
      }
    } catch {
      // The key stays as it is; the next save or start settles it.
      return
    }
    if (left.size > 0) return
    this.#legacy = undefined
    this.#finishImport()
    this.#finishImport = undefined
  }
}

function restore<Key, Value>(map: Map<Key, Value>, from: ReadonlyMap<Key, Value>): void {
  map.clear()
  for (const [key, value] of from) map.set(key, value)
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
    return new ComposerDraftSlots({ storage: globalThis.localStorage, locks, legacyKey })
  } catch {
    return undefined
  }
}
