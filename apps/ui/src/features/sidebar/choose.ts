/**
 * Several chats chosen in the list (ChatList.tsx), and what can be done with all of them at once.
 * What one chat of them can't take part in (a chat at work can't be archived) passes that one over
 * and never stops the others.
 */
import { isGoing, marked, type Chat } from '../../chats'
import { archivable } from '../../desktopMenu'

/** What is chosen. `stays`: begun with Select, so it goes on with none chosen; begun by a click
    with Ctrl or Shift it ends when the last one is let go. */
export type Chosen = { ids: ReadonlySet<string>; stays: boolean }

export function toggled(was: Chosen | null, id: string): Chosen | null {
  const ids = new Set(was?.ids)
  if (!ids.delete(id)) ids.add(id)
  return ids.size || was?.stays ? { ids, stays: was?.stays ?? false } : null
}

/** The rows from one to another, both included, whichever is above; only `to` with no `from`. */
export function between(order: readonly string[], from: string | null, to: string): string[] {
  const end = order.indexOf(to)
  if (end < 0) return []
  const start = from === null ? -1 : order.indexOf(from)
  if (start < 0) return [to]
  return order.slice(Math.min(start, end), Math.max(start, end) + 1)
}

/** `now` with the ones that come `back` to it where they stood in `was`. */
export function putBack(now: readonly string[], was: readonly string[], back: readonly string[]) {
  const order = [...now]
  for (const [i, id] of was.entries()) {
    if (!back.includes(id) || order.includes(id)) continue
    // Behind the nearest that stood before it, wherever that is now; first with none.
    const before = was.slice(0, i).findLast((one) => order.includes(one))
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, id)
  }
  return order
}

export type ManyActs = {
  /** What Pin does: unpins once all of them are pinned. */
  pin: { on: boolean; ids: string[] }
  read: { mark: 'read' | 'unread'; ids: string[] } | null
  mute: { on: boolean; ids: string[] } | null
  /** Archive, or Unarchive once all of them are archived. `ids`: the ones it can be done with. */
  archive: { on: boolean; ids: string[] } | null
  snooze: string[]
  wake: string[]
  remove: string[]
}

const idsOf = (chats: readonly Chat[]) => chats.map((chat) => chat.id)

export function actsFor(
  chats: readonly Chat[],
  pinned: readonly string[],
  isMuted: (id: string) => boolean,
): ManyActs {
  const isPinned = new Set(pinned)
  const loose = chats.filter((chat) => !isPinned.has(chat.id))
  const news = chats.filter((chat) => marked(chat) === 'read')
  const seen = chats.filter((chat) => marked(chat) === 'unread')
  const real = chats.filter((chat) => chat.real)
  const loud = real.filter((chat) => !isMuted(chat.id))
  const archived = chats.filter((chat) => chat.archived)
  const free = chats.filter((chat) => archivable(chat, isPinned.has(chat.id)))
  const away = chats.filter((chat) => !chat.archived && chat.snoozed !== undefined)
  return {
    pin: loose.length ? { on: true, ids: idsOf(loose) } : { on: false, ids: idsOf(chats) },
    read: news.length
      ? { mark: 'read', ids: idsOf(news) }
      : seen.length
        ? { mark: 'unread', ids: idsOf(seen) }
        : null,
    mute: real.length ? { on: loud.length > 0, ids: idsOf(loud.length ? loud : real) } : null,
    archive:
      archived.length && archived.length === chats.length
        ? { on: false, ids: idsOf(archived) }
        : free.length
          ? { on: true, ids: idsOf(free) }
          : null,
    snooze: idsOf(free),
    wake: idsOf(away),
    remove: idsOf(real),
  }
}

export const countWords = (n: number) => (n ? `${n} selected` : 'Select chats')

const chatsWords = (n: number) => (n === 1 ? '1 chat' : `${n} chats`)

/** What was put away, and that others weren't: a chat at work or pinned stays where it is. */
export function putAwayWords(done: number, of: number, until?: string) {
  const what =
    until === undefined
      ? done === 1
        ? 'Chat archived'
        : `${chatsWords(done)} archived`
      : done === 1
        ? `Snoozed until ${until}`
        : `${chatsWords(done)} snoozed until ${until}`
  const left = of - done
  if (left <= 0) return what
  return `${what}. ${left} ${left === 1 ? 'stays' : 'stay'}: pinned or at work`
}

/** What deleting them would lose beyond their messages. */
export type Loss = { working: number; unsaved: number; unchecked: number }

export const workingIn = (chats: readonly Chat[]) => chats.filter(isGoing).length

/** The question asked once before that is lost; none when nothing would be. */
export function lossWords(n: number, { working, unsaved, unchecked }: Loss) {
  if (!working && !unsaved && !unchecked) return null
  const one = n === 1
  const parts: string[] = []
  if (working)
    parts.push(
      one
        ? 'It is still at work and will stop.'
        : working === n
          ? 'They are still at work and will stop.'
          : working === 1
            ? '1 is still at work and will stop.'
            : `${working} are still at work and will stop.`,
    )
  if (unsaved)
    parts.push(
      one
        ? 'The unsaved work in its own folder goes too.'
        : unsaved === 1
          ? '1 has unsaved work in its own folder. It goes too.'
          : `${unsaved} have unsaved work in their own folders. It goes too.`,
    )
  if (unchecked)
    parts.push(
      one
        ? 'Its own folder couldn’t be checked for unsaved work. Any in it goes too.'
        : `${unchecked === 1 ? '1 folder' : `${unchecked} folders`} couldn’t be checked for unsaved work. Any in ${unchecked === 1 ? 'it' : 'them'} goes too.`,
    )
  return { title: one ? 'Delete this chat?' : `Delete ${n} chats?`, detail: parts.join(' ') }
}
