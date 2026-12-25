/**
 * What you typed in a chat box and didn't send, kept per chat: it is there again when you
 * come back to that chat (in the same tab or another) and after a restart, as TasteCode's
 * classic client kept its composer drafts (apps/web composer-drafts.ts, key
 * `harness.composerDrafts.v1`). Files and pictures are kept with the words (attached.ts), and a
 * file mentioned with @ as the words it would go as (@ and its path in the chat's folder).
 *
 * Kept in the window's storage under `yolren.drafts`: `{ [chat]: { text, files, at } }`. New chat's
 * boxes have no chat yet: each is kept under the key its tab has for it (PageTabs.tsx), so two
 * New chat tabs don't write over each other. '' is the one they all shared before, where the
 * classic client's is taken over to; the first New chat tab without a key takes it. The classic
 * client's drafts are taken over once (read only: its key is never changed, so going back to
 * 0.5.1 still finds them), never over a draft made here.
 */
import { useEffect, useLayoutEffect, type RefObject } from 'react'
import { chipFor, partsOf, type Attachment, type Part } from '../../message'
import { keptName, shelve, shelvePath, tidy, unshelve, type Placed } from './attached'
import { classicWords } from './classic'
import { perChat } from './per-chat'

const KEY = 'yolren.drafts'
const CLASSIC_KEY = 'harness.composerDrafts.v1'
const CLASSIC_TAKEN = 'yolren.drafts.classic'
/** The classic client's key for New chat's box. */
const CLASSIC_NEW_CHAT = 'new-chat'
/** At most this many chats keep a draft (the oldest go first). */
const MOST = 100
/** A draft longer than this is kept up to it. A message that didn't go out stands above the draft
    and counts too, so a long log that was pasted has to fit with what came after it. */
const LONGEST = 500_000

/** `going`: its chat was asked to be deleted, and the server hasn't said yet (`draftGoes`). */
type Draft = { text: string; files?: Placed[]; at: number; going?: true }

const isPlaced = (one: unknown): one is Placed => {
  const { name, at } = (one ?? {}) as Partial<Placed>
  return typeof name === 'string' && typeof at === 'number'
}

const { read, write } = perChat<Draft>(
  KEY,
  (draft) => {
    const { text, files, at, going } = (draft ?? {}) as Partial<Record<keyof Draft, unknown>>
    if (typeof text !== 'string' || typeof at !== 'number') return null
    const placed = Array.isArray(files) ? files.filter(isPlaced) : []
    if (!text && placed.length === 0) return null
    return {
      // 0.6.0 took 0.5.1's drafts over with the characters nobody sees in them.
      text: text.includes('\u2060') && placed.length === 0 ? classicWords(text, []) : text,
      ...(placed.length > 0 ? { files: placed } : {}),
      at,
      ...(going === true ? { going } : {}),
    }
  },
  MOST,
)

/** The classic client's drafts, taken over once. (Exported for the tests.) */
export function takeClassicDrafts() {
  try {
    if (localStorage.getItem(CLASSIC_TAKEN)) return
    localStorage.setItem(CLASSIC_TAKEN, '1')
    const raw: unknown = JSON.parse(localStorage.getItem(CLASSIC_KEY) ?? '{}')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const kept = read()
    let changed = false
    for (const [key, draft] of Object.entries(raw as Record<string, unknown>)) {
      // A chat that was being started when the classic client closed has no id to come back to.
      if (key.startsWith('pending:')) continue
      const { text, attachments, resources } = (draft ?? {}) as Record<string, unknown>
      const typed = classicWords(typeof text === 'string' ? text : '', resources)
      const words = typed.trim() ? typed.slice(0, LONGEST) : ''
      // It kept a file as its path.
      const paths = (Array.isArray(attachments) ? attachments : []).filter(
        (path): path is string => typeof path === 'string' && path !== '',
      )
      if (!words && paths.length === 0) continue
      const chat = key === CLASSIC_NEW_CHAT ? '' : key
      if (kept[chat]) continue
      const files = paths.map((path) => ({ name: shelvePath(path), at: words.length }))
      kept[chat] = { text: words, ...(files.length > 0 ? { files } : {}), at: 0 }
      changed = true
    }
    if (changed) write(kept)
  } catch {
    // Unreadable: nothing to take over.
  }
}

/** The boxes that went with something in them, files and all, by the same keys as the drafts:
    they last as long as the window does, and the box takes them back as it is drawn again
    (Composer.tsx). The box itself, not what it held: a message in it may still be taken out
    (features/answers/DraftBack.tsx). */
export const boxes = new Map<string, { box: HTMLElement; files: Map<number, Attachment> }>()

/** The words sent from a box that went before their files were in it, by the same keys: drawn
    again as it was, it goes on with the send (features/composer/held.ts). */
export const unfinished = new Map<string, string>()

/** The chats that are deleted: what a box of theirs that still goes holds is kept no more. */
const forgotten = new Set<string>()
export const isForgotten = (key: string) => forgotten.has(key)

/** A chat is deleted: its unsent message goes with it, and its files from the shelf. */
function forgetDraft(chat: string) {
  for (const { preview } of boxes.get(chat)?.files.values() ?? [])
    if (preview) URL.revokeObjectURL(preview)
  boxes.delete(chat)
  keepDraft(chat, '', [])
  forgotten.add(chat)
}

function markGoing(chat: string, going: boolean) {
  const kept = read()
  const draft = kept[chat]
  if (!draft || (draft.going ?? false) === going) return
  const { going: _was, ...rest } = draft
  kept[chat] = going ? { ...rest, going } : rest
  write(kept)
}

/** A chat was asked to be deleted. The server may refuse (work in its checkout nobody committed,
    no connection), and the chat then comes back with its unsent message: that stays until the
    server has said (`settleDraft`), and is marked in case the app closes before. */
export const draftGoes = (chat: string) => markGoing(chat, true)

/** What came of a chat's deletion. One that was refused takes back a send that waited too. */
export function settleDraft(chat: string, gone: boolean) {
  unfinished.delete(chat)
  if (gone) forgetDraft(chat)
  else markGoing(chat, false)
}

/** The first list of chats after a start: those the app was closed over while they were being
    deleted are in it (`listed`), or gone. Any other chat that isn't in it may still come back: its
    project was taken out of the sidebar. */
export function settleDrafts(listed: ReadonlySet<string>) {
  for (const [chat, { going }] of Object.entries(read()))
    if (going) settleDraft(chat, !listed.has(chat))
}

/** Whether words or files are kept for a box that isn't drawn. */
export function holdsDraft(key: string) {
  takeClassicDrafts()
  return boxes.has(key) || key in read()
}

/** The draft kept for a chat's box (`null`: the one New chat tabs shared). */
export function keptDraft(chat: string | null): string {
  takeClassicDrafts()
  return read()[chat ?? '']?.text ?? ''
}

/** The files kept with it, each with its place in the words. */
export const keptFiles = (chat: string): readonly Placed[] => read()[chat]?.files ?? []

/** The files that some chat's draft names. */
const named = () =>
  new Set(Object.values(read()).flatMap(({ files }) => (files ?? []).map(({ name }) => name)))

const sameFiles = (one: readonly Placed[], other: readonly Placed[]) =>
  one.length === other.length &&
  one.every(({ name, at }, i) => other[i]!.name === name && other[i]!.at === at)

/** Keeps a chat's draft; an empty one is forgotten. Without `files` those it has stay. */
export function keepDraft(chat: string | null, text: string, files?: readonly Placed[]) {
  const key = chat ?? ''
  if (forgotten.has(key)) return
  const kept = read()
  const was = kept[key]?.files ?? []
  const now = files ?? was
  if ((kept[key]?.text ?? '') === text && sameFiles(was, now)) return
  if (text || now.length > 0) {
    kept[key] = {
      text: text.slice(0, LONGEST),
      ...(now.length > 0 ? { files: [...now] } : {}),
      at: Date.now(),
      ...(kept[key]?.going ? { going: true } : {}),
    }
  } else delete kept[key]
  write(kept)
  if (was.some(({ name }) => !now.some((one) => one.name === name))) void tidy(named)
}

/** A draft's files on their way from the shelf into a box, each with its place there, which
    moves along with what is typed. */
type Coming = { places: { name: string; place: Range }[]; arrival: Promise<boolean> }
const coming = new WeakMap<HTMLElement, Coming>()

/** Files that are on their way into a box: it answers once they are in, or with false when the
    box went first. Nothing when none are. */
export const filesComing = (box: HTMLElement) => coming.get(box)?.arrival

/** The words a box holds, a file mentioned with @ as the words it goes as (message.ts), and its
    other files' chips, each after so many characters of the words. */
function readBox(box: HTMLElement) {
  let words = ''
  const chips: { id: number; chip: HTMLElement; at: number }[] = []
  for (const part of partsOf(box)) {
    if ('text' in part) {
      words += part.text
      continue
    }
    const id = part.attachment
    const chip = box.querySelector<HTMLElement>(`.yl-inline[data-id="${id}"]`)
    const said = chip?.dataset['words']
    if (said !== undefined) words += said
    else if (chip) chips.push({ id, chip, at: words.length })
  }
  return { words, chips }
}

/** The words a box holds. */
export const wordsOfBox = (box: HTMLElement) => readBox(box).words

/** Keeps what a box holds as its chat's draft (`all`: the files its chips stand for). */
export function keepBox(
  chat: string | null,
  box: HTMLElement,
  all?: ReadonlyMap<number, Attachment>,
) {
  if (forgotten.has(chat ?? '')) return
  const { words, chips } = readBox(box)
  const held = chips.map(({ id, chip, at }) => {
    const item = all?.get(id)
    return { name: keptName(chip, item), item, at }
  })
  const files = [
    ...held.map(({ name, at }) => ({ name, at })),
    ...(coming.get(box)?.places ?? []).map(({ name, place }) => ({
      name,
      at: wordsBefore(box, place),
    })),
  ].filter(({ name }) => name)
  keepDraft(
    chat,
    words,
    files.toSorted((a, b) => a.at - b.at),
  )
  for (const { name, item } of held) if (name && item) shelve(name, item)
}

function wordsBefore(box: HTMLElement, place: Range) {
  const before = document.createRange()
  before.selectNodeContents(box)
  before.setEnd(place.startContainer, place.startOffset)
  const front = document.createElement('div')
  // Something after it, or a line break at its end wouldn't count (partsOf).
  front.append(before.cloneContents(), '.')
  return wordsOfBox(front).length - 1
}

/** Where a draft's file goes in a box that holds its words: in one piece, as they are put back,
    or (a box that has been typed in since) at their end. */
function placeIn(box: HTMLElement, at: number) {
  // An empty one gets a text for it: a place in the box itself would stay in front of a message
  // that is put above the draft while its file is on its way.
  if (!box.firstChild) box.append('')
  const words = box.firstChild
  const place = document.createRange()
  if (words instanceof Text && words === box.lastChild)
    place.setStart(words, Math.min(at, words.length))
  else place.setStart(box, box.childNodes.length)
  place.collapse(true)
  return place
}

/** The shelf was looked through for what no draft names any more: once in a window. */
let tidied = false

/**
 * A chat box's draft: put back when the box is drawn empty, kept as it changes. Call it after
 * whatever else may fill the box as it opens (a fork's message), so that wins. The words are
 * there at once; files come a moment later. `all`: the files the box's chips stand for; `shown`:
 * the chips that are up and don't come in with a motion (Composer.tsx).
 */
export function useKeptDraft(
  field: RefObject<HTMLElement | null>,
  chat: string | null,
  parts: Part[],
  setParts: (parts: Part[]) => void,
  all: RefObject<Map<number, Attachment>>,
  shown: RefObject<Set<number>>,
) {
  useLayoutEffect(() => {
    const box = field.current
    if (!box) return
    const files = all.current
    // A box that goes, or turns to another chat, keeps what it holds then. A command that
    // runs (`/clear`) empties the box and turns the tab to a new chat in one go, so the
    // keeping below never saw the box empty and the command came back with the chat.
    let left = false
    const leave = () => {
      left = true
      keepBox(chat, box, files)
      coming.delete(box)
    }
    if (!tidied) {
      tidied = true
      void tidy(named)
    }
    const words = keptDraft(chat)
    const filled = words !== '' && box.textContent === '' && !box.querySelector('.yl-inline')
    if (filled) {
      box.textContent = words
      setParts(partsOf(box))
    }
    // The draft's files, but for those a box taken up again still has. What the box opened with
    // instead of the draft has files of its own.
    const has = new Set(readBox(box).chips.map(({ chip }) => chip.dataset['kept']))
    const missing = (read()[chat ?? '']?.files ?? []).filter(({ name }) => !has.has(name))
    if (missing.length === 0 || (!filled && wordsOfBox(box) !== words)) return leave
    const places = missing.map(({ name, at }) => ({ name, place: placeIn(box, at) }))
    const arrival = Promise.all(places.map(({ name }) => unshelve(name))).then((items) => {
      if (left) return false
      coming.delete(box)
      // The last first: two at one place each go in before what is there.
      for (const [i, { name, place }] of [...places.entries()].toReversed()) {
        const item = items[i]
        if (!item) continue
        const chip = chipFor(item)
        chip.dataset['kept'] = name
        files.set(item.id, item)
        shown.current.add(item.id)
        place.insertNode(chip)
      }
      setParts(partsOf(box))
      return true
    })
    coming.set(box, { places, arrival })
    return leave
    // Only when the box is drawn (or turns to another chat): not again while it's up.
  }, [field, chat, setParts, all, shown])

  useEffect(() => {
    const box = field.current
    if (box) keepBox(chat, box, all.current)
  }, [field, chat, parts, all])
}
