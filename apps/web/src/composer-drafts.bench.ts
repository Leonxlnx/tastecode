import { bench, describe } from 'vitest'
import { ComposerDraftSlots } from './composer-draft-slots.js'
import { saveComposerDrafts, upsertComposerDraft, type ComposerDraft } from './composer-drafts.js'
import { FakeDraftLocks, FakeDraftStorage } from './test-draft-storage.js'

const OPTIONS = { time: 1_200, warmupTime: 300 }
const LEGACY_KEY = 'harness.composerDrafts.v1'

/** Saved drafts as a heavy user has them: many chats, some with a pasted log. */
function makeDrafts(count: number, characters: number): Map<string, ComposerDraft> {
  const drafts = new Map<string, ComposerDraft>()
  for (let index = 0; index < count; index += 1)
    upsertComposerDraft(drafts, `chat-${index}`, { text: 'x'.repeat(characters) })
  return drafts
}

/** One more character in one draft, then the save that follows a pause in typing. */
function sharedValue(count: number, characters: number) {
  const drafts = makeDrafts(count, characters)
  const storage = new FakeDraftStorage()
  const write = (value: string | undefined) => {
    if (value === undefined) storage.removeItem(LEGACY_KEY)
    else storage.setItem(LEGACY_KEY, value)
    return true
  }
  let stored = saveComposerDrafts(drafts, new Map(), write)!
  let typed = 0
  return () => {
    upsertComposerDraft(drafts, 'chat-0', { text: 'x'.repeat(characters) + (typed += 1) })
    stored = saveComposerDrafts(drafts, stored, write)!
  }
}

async function slotPerDraft(count: number, characters: number) {
  const storage = new FakeDraftStorage()
  const slots = new ComposerDraftSlots({
    storage,
    locks: new FakeDraftLocks().window(),
    legacyKey: LEGACY_KEY,
  })
  const drafts = slots.read()
  slots.claim()
  await new Promise<void>((resolve) => slots.whenReady(resolve))
  for (const [key, draft] of makeDrafts(count, characters)) drafts.set(key, draft)
  slots.save(drafts)
  let typed = 0
  return () => {
    upsertComposerDraft(drafts, 'chat-0', { text: 'x'.repeat(characters) + (typed += 1) })
    slots.save(drafts)
    if (storage.writes.length === 0) throw new Error('the edited draft was not saved')
    storage.writes.length = 0
  }
}

for (const [count, characters] of [
  [40, 100_000],
  [50, 2_000],
] as const) {
  const slots = await slotPerDraft(count, characters)
  describe(`save after one edit, ${count} drafts of ${characters} characters`, () => {
    bench(
      'one shared value (the fallback without Web Locks)',
      sharedValue(count, characters),
      OPTIONS,
    )
    bench('one slot per draft', slots, OPTIONS)
  })
}
