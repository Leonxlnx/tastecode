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
 * Only what is drawn (and copied) of the items changes, as with a compaction (compaction.ts). Old
 * chats that hold such lines read the same way.
 */
import type { ChatFile, ChatItem } from '@yolren/contracts'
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
/** A whole turn's earlier parts: their ends, oldest first, and whether they changed files. */
const earlier = new WeakMap<TurnEnd, { ends: readonly string[]; changed: boolean }>()

function whole(before: TurnEnd, end: TurnEnd): TurnEnd {
  const was = made.get(end)
  if (was?.before === before) return was.whole
  const tokens = (before.tokens ?? 0) + (end.tokens ?? 0)
  // What another agent found in the first part's changes is said of the turn, too.
  const checks = [...(before.checks ?? []), ...(end.checks ?? [])]
  const one: TurnEnd = {
    ...end,
    ms: before.ms + end.ms,
    files: filesOf([before, end]),
    ...(tokens > 0 ? { tokens } : {}),
    ...(checks.length > 0 ? { checks } : {}),
  }
  earlier.set(one, {
    ends: [...partsBefore(before), before.id],
    changed: before.files.length > 0,
  })
  made.set(end, { before, whole: one })
  return one
}

/** The ends of the parts a turn had before its last, which it is named by; none for most. */
export const partsBefore = (end: TurnEnd): readonly string[] => earlier.get(end)?.ends ?? []

/** Whether a part before a turn's last changed files: what the server can do with the changes of
    the last part alone (undo them, have them checked) is then not all of what the turn shows. */
export const changedBefore = (end: TurnEnd) => earlier.get(end)?.changed === true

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
    if (isWentOn(item)) {
      if (join(at)) byItself = true
      else items ??= list.slice(0, at)
      continue
    }
    if (isContinue(item) && join(at)) {
      byItself = false
      continue
    }
    if (!items) continue
    if (item.kind === 'turn' && before) {
      items.push(whole(before, item))
      before = undefined
    } else items.push(item)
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
