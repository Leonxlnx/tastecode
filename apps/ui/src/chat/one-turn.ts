/**
 * A turn that was cut off as the app closed, and went on when it was open again, is one turn to
 * the person: they asked once, and the agent worked on it. The server keeps it as two, with a
 * line between them that says why the second began. Here they become one again: neither the cut
 * nor the going on is said anywhere, its time is the time at work (none of it while the app was
 * closed), and its steps and changed files are counted together. One that was cut several times
 * is still one.
 *
 * The same holds where the person pressed Continue on the card of a cut turn: a button was
 * pressed, nothing was said. A turn that was cut and did not go on keeps its end, and with it that
 * card.
 *
 * An agent also goes on by itself after it has answered: a command or a subagent it left running is
 * done, or a time it set has come. Nobody asked anything new, so that is the same turn as well, as
 * soon as the agent does something: one line for all of the work, and its newest answer under it.
 * What it had answered before is said again with the work, or stays in sight (rows.ts). A turn the
 * person stopped, one that failed and one that ended at a limit end there.
 *
 * Only what is drawn (and copied) of the items changes, as with a compaction (compaction.ts). Old
 * chats that hold such lines read the same way.
 */
import type { ChatFile, ChatItem } from '@yolren/contracts'
import { isCompactCommand } from './compaction'
import { CONTINUE } from './resume'

type TurnEnd = Extract<ChatItem, { kind: 'turn' }>

/** How the server names the line a chat goes on with by itself, and what it says: one read from
    an agent's own saved session has only the words (WENT_ON_PREFIX in
    apps/server/src/orchestrator.ts, WENT_ON_LINE in provider-session.ts). */
const WENT_ON_PREFIX = 'went-on-'
const WENT_ON_LINE = 'Went on after the app restarted'

const isWentOn = (item: ChatItem) =>
  item.kind === 'notice' && (item.id.startsWith(WENT_ON_PREFIX) || item.text === WENT_ON_LINE)

/** What Continue on a cut turn's card sends (Cards.tsx). */
const isContinue = (item: ChatItem) =>
  item.kind === 'user' &&
  !item.queued &&
  item.parts.length === 1 &&
  'text' in item.parts[0]! &&
  item.parts[0].text === CONTINUE

/** Nothing the chat has come to yet: a line of the app's own, or a message of yours that waits for
    the turn to end (it stands where it was sent until it goes). */
const isNothingYet = (item: ChatItem) =>
  item.kind === 'notice' || (item.kind === 'user' && item.queued === true)

/** Something the agent did, which only a turn has. Not what a helper that went on after the turn
    asks for (engine/chat/mirror.ts names its row), nor a step of such a helper. */
const isWork = (item: ChatItem) =>
  item.kind === 'text' ||
  item.kind === 'thinking' ||
  item.kind === 'question' ||
  item.kind === 'turn' ||
  (item.kind === 'tool' && !item.id.startsWith('ask:') && item.parent === undefined)

/** The cut turn's end that something said now goes on from: the last thing in the list, but for
    lines of the app's own and messages that wait. */
function cutEnd(list: readonly ChatItem[]): number {
  for (let at = list.length - 1; at >= 0; at--) {
    const item = list[at]!
    if (isNothingYet(item)) continue
    return item.kind === 'turn' && item.cut ? at : -1
  }
  return -1
}

/** A file that both parts changed is one file, with what each did to it. */
function filesOf(parts: readonly TurnEnd[]): ChatFile[] {
  const files = new Map<string, ChatFile>()
  for (const file of parts.flatMap((part) => part.files)) {
    const was = files.get(file.path)
    files.set(
      file.path,
      was ? { ...was, added: was.added + file.added, removed: was.removed + file.removed } : file,
    )
  }
  return [...files.values()]
}

/** The ends made last, by the last part's own: the same object while its parts are the same, so
    the rows made from it are not drawn anew with each piece of an answer. */
const made = new WeakMap<TurnEnd, { before: TurnEnd; whole: TurnEnd }>()
/** A whole turn's parts, oldest first (`ends`: what those before the last are named by), and the one
    whose changes are all that it shows (none where that is several). `newest`: the last of those it
    shows. `undone`: the parts whose changes it does not show, for they were undone. */
const earlier = new WeakMap<
  TurnEnd,
  {
    ends: readonly string[]
    parts: readonly TurnEnd[]
    changed: TurnEnd | undefined
    newest: TurnEnd
    undone: readonly TurnEnd[]
  }
>()
/** The steps that changed files in a part whose changes were undone, by its end. */
const undoing = new WeakMap<TurnEnd, readonly string[]>()
/** What each end's turn is called, where that is not after the end itself (`turnName`). */
const names = new WeakMap<TurnEnd, string>()
/** The last words of each answer the agent went on after by itself. */
const answers = new WeakSet<ChatItem>()

/** Whether an answer ends with these words, and the agent went on after it by itself. */
export const endsAnswer = (item: { id: string }) => answers.has(item as ChatItem)

/** Marks the last words of the part that ended at `end` (its place in `list`), also where you sent
    a message after them that the part had no words for any more. */
function markAnswer(list: readonly ChatItem[], end: number) {
  for (let at = end - 1; at >= 0; at--) {
    const item = list[at]!
    if (item.kind === 'turn') return
    if (item.kind !== 'text' || !item.text.trim()) continue
    if (!item.plan) answers.add(item)
    return
  }
}

/** Keeps which steps changed files in the undone part that ended at `end` (its place in the chat's
    own `list`). Anew each time: a long chat's earlier rows may bring the first of them. */
function markUndone(list: readonly ChatItem[], end: number) {
  const steps: string[] = []
  for (let at = end - 1; at >= 0; at--) {
    const item = list[at]!
    if (item.kind === 'turn') break
    if (item.kind === 'tool' && item.file) steps.push(item.id)
  }
  undoing.set(list[end] as TurnEnd, steps)
}

const partsOf = (end: TurnEnd): readonly TurnEnd[] => earlier.get(end)?.parts ?? [end]

function whole(before: TurnEnd, end: TurnEnd): TurnEnd {
  const was = made.get(end)
  if (was?.before === before) return was.whole
  const tokens = (before.tokens ?? 0) + (end.tokens ?? 0)
  // What another agent found in the first part's changes is said of the turn, too.
  const checks = [...(before.checks ?? []), ...(end.checks ?? [])]
  // What was undone is not part of what the turn did. Where all of it was, the last of it is shown,
  // as undone.
  const parts = [...partsOf(before), ...partsOf(end)]
  const changing = parts.filter((part) => part.files.length > 0)
  const standing = changing.filter((part) => !part.undone)
  const shown = standing.length > 0 ? standing : changing.slice(-1)
  const changed = shown.length > 1 ? undefined : (shown[0] ?? end)
  const one: TurnEnd = {
    ...end,
    ms: before.ms + end.ms,
    files: filesOf(shown),
    ...(tokens > 0 ? { tokens } : {}),
    ...(checks.length > 0 ? { checks } : {}),
  }
  if (changed?.undone) one.undone = true
  else delete one.undone
  earlier.set(one, {
    ends: [...partsBefore(before), before.id],
    parts,
    changed,
    newest: shown.at(-1) ?? end,
    undone: changing.filter((part) => !shown.includes(part)),
  })
  const name = names.get(end) ?? turnName(before)
  for (const part of [before, end, one]) names.set(part, name)
  made.set(end, { before, whole: one })
  return one
}

/** The ends of the parts a turn had before its last, which it is named by; none for most. */
export const partsBefore = (end: TurnEnd): readonly string[] => earlier.get(end)?.ends ?? []

/** What a turn's lines are called by, for the reader to find them as they left them: its first part,
    so an open one stays open as the agent goes on, or the first that was here when a long chat's
    earlier parts come in. */
export const turnName = (end: TurnEnd): string => {
  if (!names.has(end)) names.set(end, end.id)
  return names.get(end)!
}

/** The part of a turn whose changes are all that the turn shows: what the server can do with one
    part's changes (undo them, have them checked) is done with that one's. None where several parts
    changed files; most turns are one part. */
export function changesOf(end: TurnEnd): TurnEnd | undefined {
  const parts = earlier.get(end)
  return parts ? parts.changed : end
}

/** The last part of a turn that changed files: the one that is checked when its changes are asked
    to be checked again. */
export const newestChangesOf = (end: TurnEnd): TurnEnd => earlier.get(end)?.newest ?? end

/** The steps of a turn whose changes were undone while others of it stand: they are not shown as
    its changes. None for most. */
export function undoneSteps(end: TurnEnd): ReadonlySet<string> | undefined {
  const undone = earlier.get(end)?.undone
  if (!undone?.length) return undefined
  return new Set(undone.flatMap((part) => undoing.get(part) ?? []))
}

/**
 * The chat's items with each turn that went on as one. `worked`: how long the turn under way had
 * worked before it was cut (0 for one that never was). `goesOn`: the chat is at work or about to
 * be by itself, so a cut turn at its end is one under way, before anything says so. The list
 * itself where nothing went on.
 */
export function asOneTurn(
  list: readonly ChatItem[],
  goesOn = false,
): { items: readonly ChatItem[]; worked: number } {
  let items: ChatItem[] | undefined
  let before: TurnEnd | undefined
  // Where the end of that part stood, and whether the app was to go on from it by itself.
  let place = 0
  let byItself = false
  // Where a turn ended that nothing was said after yet: the agent may go on from it by itself.
  let ended = -1
  // Whether that turn is a compaction the person asked for, which is a line of its own.
  let compacts = false
  const join = (upTo: number, said = items ?? list.slice(0, upTo)) => {
    const cut = cutEnd(said)
    if (cut < 0) return false
    items = said
    place = cut
    before = items.splice(cut, 1)[0] as TurnEnd
    return true
  }
  for (let at = 0; at < list.length; at++) {
    const item = list[at]!
    if (item.kind === 'turn' && item.undone) markUndone(list, at)
    if (isWentOn(item)) {
      if (join(at)) byItself = true
      else items ??= list.slice(0, at)
      continue
    }
    if (isContinue(item) && join(at)) {
      byItself = false
      continue
    }
    if (item.kind === 'user' && !item.queued) {
      ended = -1
      compacts = isCompactCommand(item)
    } else if (ended >= 0 && isWork(item)) {
      items ??= list.slice(0, at)
      markAnswer(items, ended)
      before = items.splice(ended, 1)[0] as TurnEnd
      byItself = false
      ended = -1
    }
    let now = item
    if (item.kind === 'turn' && before) {
      now = whole(before, item)
      before = undefined
    }
    items?.push(now)
    if (now.kind === 'turn' && !now.cut) {
      if (now.state === 'done' && !now.limit && !compacts) ended = items ? items.length - 1 : at
      // What the agent does by itself after a compaction is a turn that it can go on from.
      compacts = false
    }
  }
  if (goesOn) {
    if (!before && cutEnd(items ?? list) >= 0) join(list.length)
  } else if (before && byItself && items?.slice(place).every(isNothingYet)) {
    // It was to go on and never did: it ends where it was cut, with its card and its Continue.
    items.splice(place, 0, before)
    before = undefined
  }
  return { items: items ?? list, worked: before?.ms ?? 0 }
}
