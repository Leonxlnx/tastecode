import { describe, expect, it, vi } from 'vitest'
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
  const open = async () => {
    const lock = locks.window()
    const slots = new ComposerDraftSlots({
      storage,
      locks: lock,
      legacyKey: LEGACY_KEY,
      now: () => (clock += 1),
      newId: () => `w${(ids += 1)}`,
      retryAdoptionMs: 0,
    })
    const drafts = slots.read()
    slots.claim()
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    return {
      slots,
      drafts,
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

  it('shows the draft saved last, whichever window saved it, as the shared value did', async () => {
    const { storage, open } = profile()
    const first = await open()
    const other = await open()
    first.edit('chat', 'mine')
    first.save()
    other.edit('chat', 'theirs, saved later')
    other.save()

    // The first window reloads while the other stays open: it shows a copy of the later
    // save and leaves that slot alone; its own older slot is dropped.
    first.close()
    const reloaded = await open()
    expect(reloaded.texts()).toEqual({ chat: 'theirs, saved later' })
    expect(storage.slots()).toEqual({ 'w2/chat': 'theirs, saved later' })
    reloaded.edit('chat', 'mine, continued')
    reloaded.save()
    expect(storage.slots()).toEqual({
      'w2/chat': 'theirs, saved later',
      'w3/chat': 'mine, continued',
    })
  })

  it('takes the slots of a window that closed later, at a save, and clears what was sent', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('sent', 'sent in the second window')
    first.edit('kept', 'kept')
    first.edit('edited', 'old')
    first.save()
    const second = await open()
    second.edit('sent', '')
    second.edit('edited', 'new')
    second.save()
    expect(Object.keys(storage.slots()).sort()).toEqual([
      'w1/edited',
      'w1/kept',
      'w1/sent',
      'w2/edited',
    ])

    // The first window goes; the second one's next save notices and owns what it left.
    await new Promise((resolve) => setTimeout(resolve, 10))
    first.close()
    second.save()
    await vi.waitFor(() =>
      expect(storage.slots()).toEqual({ 'w1/kept': 'kept', 'w2/edited': 'new' }),
    )
    second.edit('kept', 'kept, continued')
    second.save()
    expect(storage.slots()).toEqual({ 'w1/kept': 'kept, continued', 'w2/edited': 'new' })
  })

  it('leaves a slot its closed owner saved after this window read it', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('chat', 'read by the second window')
    first.save()
    const second = await open()
    first.edit('chat', 'typed on after that')
    first.save()
    second.edit('chat', '')
    first.close()
    second.save()
    await new Promise((resolve) => setTimeout(resolve, 10))
    second.save()
    expect(storage.slots()).toEqual({ 'w1/chat': 'typed on after that' })
  })

  it('takes no lock and writes nothing until it is claimed', async () => {
    const { storage, locks } = profile()
    storage.values.set(LEGACY_KEY, JSON.stringify({ a: draft('one') }))
    const slots = new ComposerDraftSlots({ storage, locks: locks.window(), legacyKey: LEGACY_KEY })
    const drafts = slots.read()
    expect([...drafts.keys()]).toEqual(['a'])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(locks.held).toBe(0)
    expect(slots.ready).toBe(false)
    expect(storage.writes).toEqual([])
    // A save is the mounted app speaking: it starts the claim that an effect would have.
    expect(slots.save(drafts)).toBe(false)
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    expect(locks.held).toBeGreaterThan(0)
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

  it('keeps a draft that did not fit in the shared key, and only that one', async () => {
    const { storage, open } = profile()
    storage.values.set(
      LEGACY_KEY,
      JSON.stringify({ a: draft('one'), big: draft('x'.repeat(500)), gone: draft('cleared') }),
    )
    storage.quota = storage.used + 150
    const window = await open()
    window.edit('gone', '')
    window.save()
    // The imported draft left the key, so no draft is stored twice and none is lost.
    expect(storage.slots()).toEqual({ 'w1/a': 'one' })
    expect(JSON.parse(storage.getItem(LEGACY_KEY)!)).toEqual({ big: draft('x'.repeat(500)) })

    // Later saves in the same window go on: newer slots are never set back at a start.
    window.edit('a', 'one, edited')
    window.save()
    window.close()
    const next = await open()
    expect(next.texts()).toEqual({ a: 'one, edited', big: 'x'.repeat(500) })
    window.close()

    storage.quota = Infinity
    next.save()
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
    expect(storage.slots()).toEqual({ 'w1/a': 'one, edited', 'w2/big': 'x'.repeat(500) })
  })

  it('finishes the import at a later save of the same window', async () => {
    const { storage, open } = profile()
    storage.values.set(LEGACY_KEY, JSON.stringify({ big: draft('x'.repeat(500)) }))
    storage.quota = storage.used + 100
    const window = await open()
    window.save()
    expect(storage.slots()).toEqual({})
    storage.quota = Infinity
    window.edit('other', 'typed')
    window.save()
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
    expect(storage.slots()).toEqual({ 'w1/big': 'x'.repeat(500), 'w1/other': 'typed' })
  })

  it('removes a shared key that holds no draft it can read', async () => {
    const { storage, open } = profile()
    storage.values.set(LEGACY_KEY, '{not json')
    const window = await open()
    expect(window.texts()).toEqual({})
    window.save()
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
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

  it('joins what an older build wrote since behind the slot of the same chat', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('a', 'from the slots')
    first.edit('b', 'only in a slot')
    first.save()
    first.close()
    storage.values.set(
      LEGACY_KEY,
      JSON.stringify({ a: draft('from the older build'), c: draft('only in the older build') }),
    )

    const next = await open()
    expect(next.texts()).toEqual({
      a: 'from the slots\n\nfrom the older build',
      b: 'only in a slot',
      c: 'only in the older build',
    })
    next.save()
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
    // The joined draft is written over the slot it started from.
    expect(storage.slots()).toEqual({
      'w1/a': 'from the slots\n\nfrom the older build',
      'w1/b': 'only in a slot',
      'w2/c': 'only in the older build',
    })
  })

  it('keeps both halves of a joined draft stored while the joined one does not fit', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('a', 'from the slots')
    first.save()
    first.close()
    const legacy = JSON.stringify({ a: draft('from the older build') })
    storage.values.set(LEGACY_KEY, legacy)
    storage.quota = storage.used + 5

    const next = await open()
    next.save()
    expect(storage.slots()).toEqual({ 'w1/a': 'from the slots' })
    expect(storage.getItem(LEGACY_KEY)).toBe(legacy)
    next.close()

    storage.quota = Infinity
    const third = await open()
    expect(third.texts()).toEqual({ a: 'from the slots\n\nfrom the older build' })
    third.save()
    expect(storage.slots()).toEqual({ 'w1/a': 'from the slots\n\nfrom the older build' })
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('removes both halves of a joined draft that is sent before it could be written', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('a', 'from the slots')
    first.save()
    first.close()
    storage.values.set(LEGACY_KEY, JSON.stringify({ a: draft('from the older build') }))
    storage.quota = storage.used + 5

    const next = await open()
    next.save()
    next.drafts.delete('a')
    next.save()
    expect(storage.slots()).toEqual({})
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
    next.close()
    expect((await open()).texts()).toEqual({})
  })

  it('removes the slot of a joined draft cleared before the first save', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('a', 'from the slots')
    first.save()
    first.close()
    storage.values.set(LEGACY_KEY, JSON.stringify({ a: draft('from the older build') }))

    const next = await open()
    next.drafts.delete('a')
    next.save()
    expect(storage.slots()).toEqual({})
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('does not join a slot to the same draft still in the shared key', async () => {
    const { storage, open } = profile()
    const first = await open()
    first.edit('a', 'same words')
    first.save()
    first.close()
    // A start that wrote the slot and stopped before the key went.
    storage.values.set(LEGACY_KEY, JSON.stringify({ a: draft('same words') }))
    const writes = storage.writes.length

    const next = await open()
    expect(next.texts()).toEqual({ a: 'same words' })
    next.save()
    expect(storage.slots()).toEqual({ 'w1/a': 'same words' })
    expect(storage.writes).toHaveLength(writes)
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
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

  it('keeps an imported draft of a group storage refused in the shared key, also moved', async () => {
    const { storage, open } = profile()
    const log = draft('x'.repeat(500))
    storage.values.set(LEGACY_KEY, JSON.stringify({ 'new-chat': log }))
    storage.quota = storage.used + 5
    const window = await open()
    const together = (key: string) => key.startsWith('new-chat')
    expect(window.slots.save(window.drafts, together)).toBe(false)

    // New chat goes to its project, as a project switch moves it; its slot is still refused.
    window.drafts.set('new-chat:a', window.drafts.get('new-chat')!)
    window.drafts.delete('new-chat')
    expect(window.slots.save(window.drafts, together)).toBe(false)
    expect(storage.slots()).toEqual({})
    expect(JSON.parse(storage.getItem(LEGACY_KEY)!)).toEqual({ 'new-chat': log })

    storage.quota = Infinity
    expect(window.slots.save(window.drafts, together)).toBe(true)
    expect(storage.slots()).toEqual({ 'w1/new-chat:a': 'x'.repeat(500) })
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('keeps an imported draft the save leaves as stored in the shared key, also moved', async () => {
    const { storage, open } = profile()
    storage.values.set(
      LEGACY_KEY,
      JSON.stringify({ 'new-chat': draft('live'), chat: draft('other') }),
    )
    const window = await open()
    window.drafts.set('new-chat:a', window.drafts.get('new-chat')!)
    window.drafts.delete('new-chat')
    const together = (key: string) => key.startsWith('new-chat')
    expect(window.slots.save(window.drafts, undefined, together)).toBe(true)
    expect(storage.slots()).toEqual({ 'w1/chat': 'other' })
    expect(JSON.parse(storage.getItem(LEGACY_KEY)!)).toEqual({ 'new-chat': draft('live') })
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
    slots.claim()
    upsertComposerDraft(drafts, 'chat', { text: 'typed at once' })
    expect(slots.ready).toBe(false)
    expect(slots.save(drafts)).toBe(false)
    expect(storage.writes).toEqual([])
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    expect(slots.save(drafts)).toBe(true)
    expect(storage.slots()).toEqual({ 'w1/chat': 'typed at once' })
  })

  it('owns every slot where the lock manager fails, as each window owned the shared value', async () => {
    const { storage, open } = profile()
    const before = await open()
    before.edit('sent', 'left by an earlier window')
    before.save()
    storage.values.set(LEGACY_KEY, JSON.stringify({ old: draft('from the shared key') }))

    const slots = new ComposerDraftSlots({
      storage,
      locks: { request: () => Promise.reject(new Error('SecurityError')) },
      legacyKey: LEGACY_KEY,
      newId: () => 'broken',
    })
    const drafts = slots.read()
    slots.claim()
    await new Promise<void>((resolve) => slots.whenReady(resolve))
    upsertComposerDraft(drafts, 'chat', { text: 'kept' })
    // A draft sent here leaves storage, and the shared key is still imported.
    upsertComposerDraft(drafts, 'sent', { text: '' })
    slots.save(drafts)
    expect(storage.slots()).toEqual({
      'broken/chat': 'kept',
      'broken/old': 'from the shared key',
    })
    expect(storage.getItem(LEGACY_KEY)).toBeNull()
  })

  it.each(['owner', 'migration'] as const)(
    'saves the edited legacy draft when the %s lock never answers',
    async (stalled) => {
      vi.useFakeTimers()
      try {
        const { storage, locks } = profile()
        storage.setItem(LEGACY_KEY, JSON.stringify({ chat: draft('old') }))
        const working = locks.window()
        const slots = new ComposerDraftSlots({
          storage,
          locks: {
            request: (name, options, callback) =>
              stalled === 'owner' || name === 'harness.composerDrafts.migration'
                ? new Promise(() => undefined)
                : working.request(name, options, callback),
          },
          legacyKey: LEGACY_KEY,
          newId: () => 'w1',
        })
        const drafts = slots.read()
        slots.claim()
        upsertComposerDraft(drafts, 'chat', { text: 'edited' })
        expect(slots.save(drafts)).toBe(false)
        await vi.advanceTimersByTimeAsync(2_000)
        slots.save(drafts)
        expect(storage.slots()).toEqual({ 'w1/chat': 'edited' })
        expect(storage.getItem(LEGACY_KEY)).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('leaves another owner’s slot alone when its lock answers after the timeout', async () => {
    vi.useFakeTimers()
    try {
      const { storage, locks } = profile()
      storage.setItem(`${ROOT}other/chat`, JSON.stringify({ savedAt: 1, draft: draft('original') }))
      const working = locks.window()
      let answer!: () => void
      const late = new Promise<void>((resolve) => {
        answer = resolve
      })
      const slots = new ComposerDraftSlots({
        storage,
        locks: {
          request: async (name, options, callback) => {
            if (name === `${ROOT}other`) await late
            return working.request(name, options, callback)
          },
        },
        legacyKey: LEGACY_KEY,
        newId: () => 'w1',
      })
      const drafts = slots.read()
      slots.claim()
      await vi.advanceTimersByTimeAsync(2_000)
      upsertComposerDraft(drafts, 'chat', { text: 'mine' })
      slots.save(drafts)
      expect(storage.slots()).toEqual({ 'other/chat': 'original', 'w1/chat': 'mine' })
      answer()
      await vi.advanceTimersByTimeAsync(0)
      expect(locks.held).toBe(1)
    } finally {
      vi.useRealTimers()
    }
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
