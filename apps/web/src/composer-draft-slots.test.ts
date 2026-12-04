import { describe, expect, it } from 'vitest'
import { ComposerDraftSlots } from './composer-draft-slots.js'
import { upsertComposerDraft, type ComposerDraft } from './composer-drafts.js'
import { FakeDraftLocks, FakeDraftStorage } from './test-draft-storage.js'

const LEGACY_KEY = 'harness.composerDrafts.v1'
const ROOT = 'harness.composerDrafts.v2/'
const draft = (text: string): ComposerDraft => ({ text, attachments: [], resources: [] })

function profile() {
  const storage = new FakeDraftStorage()
  const locks = new FakeDraftLocks()
  let ids = 0
  let clock = 0
  /** Opens a window and waits until it knows what it owns. */
  const open = async (session = new Map<string, string>()) => {
    const lock = locks.window()
    const slots = new ComposerDraftSlots({
      storage,
      session: {
        getItem: (key) => session.get(key) ?? null,
        setItem: (key, value) => void session.set(key, value),
      },
      locks: lock,
      legacyKey: LEGACY_KEY,
      now: () => (clock += 1),
      newId: () => `w${(ids += 1)}`,
    })
    const drafts = slots.read()
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    return {
      slots,
      drafts,
      session,
      edit: (key: string, text: string) => upsertComposerDraft(drafts, key, { text }),
      save: () => slots.save(drafts),
      close: () => lock.close(),
      texts: () => Object.fromEntries([...drafts].map(([key, value]) => [key, value.text])),
    }
  }
  return { storage, locks, open }
}

describe('composer draft slots', () => {
  it('writes exactly one key when one of 50 stored drafts changes', async () => {
    const { storage, open } = profile()
    const window = await open()
    for (let index = 0; index < 50; index += 1) window.edit(`chat-${index}`, 'x'.repeat(10_000))
    window.save()
    expect(storage.writes).toHaveLength(50)
    storage.writes.length = 0

    window.edit('chat-7', 'changed')
    window.save()
    expect(storage.writes).toEqual([`${ROOT}w1/chat-7`])
    expect(storage.getItem(`${ROOT}w1/chat-7`)!.length).toBeLessThan(200)
    expect(storage.removals).toEqual([])

    // Nothing changed: nothing is written, whatever the number of drafts.
    storage.writes.length = 0
    window.save()
    expect(storage.writes).toEqual([])
  })

  it('does not write a draft replaced by an equal one', async () => {
    const { storage, open } = profile()
    const window = await open()
    window.edit('chat', 'same')
    window.save()
    storage.writes.length = 0
    window.edit('chat', 'other')
    window.edit('chat', 'same')
    window.save()
    expect(storage.writes).toEqual([])
  })

  it('removes the slot of a cleared draft and never stores a pending chat', async () => {
    const { storage, open } = profile()
    const window = await open()
    window.edit('chat', 'words')
    window.edit('pending:1', 'not restorable')
    window.save()
    expect(storage.slots()).toEqual({ 'w1/chat': 'words' })
    window.edit('chat', '')
    window.save()
    expect(storage.slots()).toEqual({})
  })

  it('keeps the edits of two open windows apart, where one shared value lost one', async () => {
    const { storage, open } = profile()
    storage.values.set(LEGACY_KEY, JSON.stringify({ x: draft('0'), y: draft('0') }))
    const first = await open()
    first.save()
    const second = await open()
    // The second window starts with what was saved, as it did with the shared value.
    expect(second.texts()).toEqual({ x: '0', y: '0' })

    first.edit('x', '1')
    first.save()
    second.edit('y', '1')
    second.save()
    expect(storage.slots()).toEqual({ 'w1/x': '1', 'w1/y': '0', 'w2/y': '1' })

    first.close()
    second.close()
    const next = await open()
    expect(next.texts()).toEqual({ x: '1', y: '1' })
  })

  it('never writes or removes the slot of a window that is still open', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('kept', 'first window')
    first.edit('sent', 'first window')
    first.save()
    const second = await open()
    expect(second.texts()).toEqual({ kept: 'first window', sent: 'first window' })

    // The second window sends one copy and saves: the first window's slots stay.
    second.edit('sent', '')
    second.save()
    expect(storage.slots()).toEqual({ 'w1/kept': 'first window', 'w1/sent': 'first window' })
    expect(storage.removals).toEqual([])

    // A copy it changes gets a slot of its own.
    second.edit('kept', 'second window')
    second.save()
    expect(storage.slots()).toEqual({
      'w1/kept': 'first window',
      'w1/sent': 'first window',
      'w2/kept': 'second window',
    })
    first.edit('kept', 'first window again')
    first.save()
    expect(storage.slots()['w2/kept']).toBe('second window')
  })

  it('adopts the slots of a closed window at the next start and writes them in place', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('a', 'left behind')
    first.edit('b', 'left behind too')
    first.save()
    first.close()

    const second = await open()
    expect(second.texts()).toEqual({ a: 'left behind', b: 'left behind too' })
    // Adopting writes nothing.
    expect(storage.writes).toHaveLength(2)
    second.edit('a', 'continued')
    second.edit('b', '')
    second.save()
    expect(storage.slots()).toEqual({ 'w1/a': 'continued' })
  })

  it('keeps the newest of two closed windows’ drafts for one chat and drops the other', async () => {
    const { storage, open } = profile()
    const first = await open()
    const second = await open()
    first.edit('chat', 'older')
    first.save()
    second.edit('chat', 'newer')
    second.save()
    first.close()
    second.close()

    const next = await open()
    expect(next.texts()).toEqual({ chat: 'newer' })
    expect(storage.slots()).toEqual({ 'w2/chat': 'newer' })
  })

  it('keeps its own slots over a reload, and gives a duplicated tab an id of its own', async () => {
    const { storage, open } = profile()
    const first = await open()
    const other = await open()
    first.edit('chat', 'mine')
    first.save()
    other.edit('chat', 'theirs, saved later')
    other.save()

    // A reload: the same session storage, the old page's locks gone.
    first.close()
    const reloaded = await open(first.session)
    expect(reloaded.texts()).toEqual({ chat: 'mine' })
    reloaded.edit('chat', 'mine, continued')
    reloaded.save()
    expect(storage.slots()).toEqual({
      'w1/chat': 'mine, continued',
      'w2/chat': 'theirs, saved later',
    })

    // A duplicated tab copies the session storage while the original lives.
    const duplicate = await open(new Map(reloaded.session))
    duplicate.edit('new', 'from the duplicate')
    duplicate.save()
    expect(Object.keys(storage.slots()).sort()).toEqual(['w1/chat', 'w2/chat', 'w3/new'])
  })

  it('imports the shared key once and removes it only after its drafts are in slots', async () => {
    const { storage, open } = profile()
    const legacy = JSON.stringify({ a: draft('one'), b: draft('two') })
    storage.values.set(LEGACY_KEY, legacy)
    const window = await open()
    expect(window.texts()).toEqual({ a: 'one', b: 'two' })
    // Ownership alone changes nothing in storage.
    expect(storage.getItem(LEGACY_KEY)).toBe(legacy)
    expect(storage.slots()).toEqual({})

    window.save()
    expect(storage.slots()).toEqual({ 'w1/a': 'one', 'w1/b': 'two' })
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
    // The slots were written before the key went.
    expect(storage.writes).toHaveLength(2)
    expect(storage.removals).toEqual([LEGACY_KEY])
  })

  it('keeps the shared key when a draft of it did not fit, and imports again next time', async () => {
    const { storage, open } = profile()
    const legacy = JSON.stringify({ a: draft('one'), big: draft('x'.repeat(500)) })
    storage.values.set(LEGACY_KEY, legacy)
    storage.quota = storage.used + 200
    const window = await open()
    window.save()
    expect(storage.slots()).toEqual({ 'w1/a': 'one' })
    expect(storage.getItem(LEGACY_KEY)).toBe(legacy)
    window.close()

    storage.quota = Infinity
    const next = await open()
    expect(next.texts()).toEqual({ a: 'one', big: 'x'.repeat(500) })
    next.save()
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
    expect(Object.keys(storage.slots()).sort()).toEqual(['w2/a', 'w2/big'])
  })

  it('lets only one of two windows starting together import the shared key', async () => {
    const { storage, open } = profile()
    storage.values.set(LEGACY_KEY, JSON.stringify({ a: draft('one') }))
    const [first, second] = await Promise.all([open(), open()])
    expect(first.texts()).toEqual({ a: 'one' })
    expect(second.texts()).toEqual({ a: 'one' })
    second.save()
    first.save()
    expect(Object.keys(storage.slots())).toHaveLength(1)
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('takes the shared key over the slots when an older build wrote it since', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('a', 'from the slots')
    first.edit('b', 'only in a slot')
    first.save()
    first.close()
    storage.values.set(LEGACY_KEY, JSON.stringify({ a: draft('from the older build') }))

    const next = await open()
    expect(next.texts()).toEqual({ a: 'from the older build', b: 'only in a slot' })
    next.save()
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
    expect(Object.values(storage.slots()).sort()).toEqual([
      'from the older build',
      'only in a slot',
    ])
  })

  it('never shrinks or removes a saved draft when storage refuses its new version', async () => {
    const { storage, open } = profile()
    const window = await open()
    window.edit('grows', 'saved')
    window.edit('other', 'saved')
    window.save()
    storage.quota = storage.used + 200

    window.edit('grows', 'x'.repeat(1_000))
    window.edit('other', 'changed')
    window.edit('new', 'small')
    window.save()
    // Each slot stands alone: the refused one keeps its saved version, the rest are saved.
    expect(storage.slots()).toEqual({
      'w1/grows': 'saved',
      'w1/other': 'changed',
      'w1/new': 'small',
    })
    // Memory keeps the long draft, and the next save tries it again.
    expect(window.texts()['grows']).toBe('x'.repeat(1_000))
    storage.quota = Infinity
    window.save()
    expect(storage.slots()['w1/grows']).toBe('x'.repeat(1_000))
  })

  it('makes room first: a draft that shrinks or goes is written before one that grows', async () => {
    const { storage, open } = profile()
    const window = await open()
    window.edit('a-grows', 'x'.repeat(100))
    window.edit('z-shrinks', 'x'.repeat(600))
    window.save()
    storage.quota = storage.used + 50

    window.edit('a-grows', 'x'.repeat(500))
    window.edit('z-shrinks', 'x')
    window.save()
    expect(storage.slots()).toEqual({ 'w1/a-grows': 'x'.repeat(500), 'w1/z-shrinks': 'x' })
  })

  it('saves the drafts named together all or none', async () => {
    const { storage, open } = profile()
    const window = await open()
    window.edit('new-chat', 'for project a')
    window.edit('new-chat:b', 'parked')
    window.edit('chat', 'saved')
    window.save()
    storage.quota = storage.used + 60
    const before = storage.slots()

    // New chat changes hands: one of the pair shrinks, the other grows past the quota.
    window.edit('new-chat', 'b')
    window.edit('new-chat:a', 'x'.repeat(1_000))
    window.edit('chat', 'changed')
    const together = (key: string) => key.startsWith('new-chat')
    expect(window.slots.save(window.drafts, together)).toBe(false)
    expect(storage.slots()).toEqual({ ...before, 'w1/chat': 'changed' })

    // Left as stored on request, while the others are saved.
    window.edit('chat', 'changed again')
    expect(window.slots.save(window.drafts, undefined, together)).toBe(true)
    expect(storage.slots()).toEqual({ ...before, 'w1/chat': 'changed again' })

    storage.quota = Infinity
    expect(window.slots.save(window.drafts, together)).toBe(true)
    expect(storage.slots()).toEqual({
      'w1/new-chat': 'b',
      'w1/new-chat:a': 'x'.repeat(1_000),
      'w1/new-chat:b': 'parked',
      'w1/chat': 'changed again',
    })
  })

  it('saves nothing before it knows what it owns', async () => {
    const storage = new FakeDraftStorage()
    const slots = new ComposerDraftSlots({
      storage,
      locks: new FakeDraftLocks().window(),
      legacyKey: LEGACY_KEY,
      newId: () => 'w1',
    })
    const drafts = slots.read()
    upsertComposerDraft(drafts, 'chat', { text: 'typed at once' })
    expect(slots.ready).toBe(false)
    expect(slots.save(drafts)).toBe(false)
    expect(storage.writes).toEqual([])
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    expect(slots.save(drafts)).toBe(true)
    expect(storage.slots()).toEqual({ 'w1/chat': 'typed at once' })
  })

  it('still saves where the lock manager fails', async () => {
    const storage = new FakeDraftStorage()
    const slots = new ComposerDraftSlots({
      storage,
      locks: { request: () => Promise.reject(new Error('SecurityError')) },
      legacyKey: LEGACY_KEY,
      newId: () => 'w1',
    })
    const drafts = slots.read()
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    upsertComposerDraft(drafts, 'chat', { text: 'kept' })
    slots.save(drafts)
    expect(storage.slots()).toEqual({ 'w1/chat': 'kept' })
  })

  it('ignores a slot it cannot read', async () => {
    const { storage, open } = profile()
    storage.values.set(`${ROOT}gone/chat`, '{not json')
    storage.values.set(`${ROOT}gone/other`, JSON.stringify({ savedAt: 1, draft: { text: 5 } }))
    const window = await open()
    expect(window.texts()).toEqual({})
  })

  it('keeps a draft key that holds a slash, as a project path does', async () => {
    const { open } = profile()
    const first = await open()
    first.edit('new-chat:C:/work/app', 'parked')
    first.save()
    first.close()
    expect((await open()).texts()).toEqual({ 'new-chat:C:/work/app': 'parked' })
  })
})
