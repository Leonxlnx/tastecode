/**
 * The order of what works beside the chats, one list of all of it: what runs now by chat, the open
 * one's first; then what ended, by day, the open chat's before the others'. The newest first in
 * each. Pure; the hooks that gather it are store.ts.
 */
import type { ChatHelper } from '@yolren/contracts'
import { dayHead } from '../../when'
import type { Task } from '../../tasks'
import { endOf as helperEnd, type Asks } from '../subagents/asked'

/** A subagent or a workflow of a chat, or a task its agent left running. */
export type Work = {
  /** The same while it runs and after. */
  id: string
  /** None: an example. */
  chat: string | undefined
  /** That chat's title. */
  from: string
  running: boolean
  at: number
  /** When it ended. */
  end: number
} & ({ helper: ChatHelper; task?: undefined } | { task: Task; helper?: undefined })

/** Many subagents one of your messages started, once they ended: one row for all of them. */
export type Batch = {
  id: string
  chat: string
  helpers: Work[]
  failed: number
  /** That message's first words; '' where it isn't loaded. */
  text: string
  end: number
}

/** As many of a group's rows show by themselves. */
export const FIRST_ROWS = 12
/** Fewer subagents than this stay rows of their own. */
const BATCH = 4

export const helperId = (chat: string, item: string) => `helper ${chat} ${item}`

/** All of it, each once: a workflow is a task of its chat and a row of it as well. */
export function gather(
  tasks: readonly Task[],
  helpers: ReadonlyMap<string, readonly ChatHelper[]>,
  titleOf: (chat: string) => string,
): Work[] {
  const all: Work[] = []
  const known = new Set<string>()
  for (const [chat, list] of helpers)
    for (const helper of list) {
      const id = helperId(chat, helper.item)
      known.add(id)
      const running = helper.state === 'running'
      const end = running ? 0 : helperEnd(helper)
      all.push({ id, chat, from: titleOf(chat), running, at: helper.at, end, helper })
    }
  for (const task of tasks) {
    if (task.chat && task.item && known.has(helperId(task.chat, task.item))) continue
    all.push({
      id: task.id,
      chat: task.chat,
      from: task.from,
      running: task.status === 'running',
      at: task.started,
      end: task.ended ?? task.started,
      task,
    })
  }
  return all
}

export type ChatWork = { chat: string | undefined; from: string; work: Work[] }

/** What waits for you comes first, what waits for room last. */
const rank = ({ helper }: Work) => (helper?.needs ? 0 : helper?.queued ? 2 : 1)

/** What runs now, by chat: the open one's first, then the chat something began in last. */
export function runningByChat(work: readonly Work[], here: string | null): ChatWork[] {
  const chats = new Map<string | undefined, ChatWork>()
  for (const one of work.filter((one) => one.running).sort((a, b) => b.at - a.at)) {
    // An example has no chat, only the name of one.
    const key = one.chat ?? one.from
    let group = chats.get(key)
    if (!group) chats.set(key, (group = { chat: one.chat, from: one.from, work: [] }))
    group.work.push(one)
  }
  const groups = [...chats.values()]
  for (const { work } of groups) work.sort((a, b) => rank(a) - rank(b) || b.at - a.at)
  const own = (group: ChatWork) => (here !== null && group.chat === here ? 0 : 1)
  return groups.sort((a, b) => own(a) - own(b))
}

export type DayWork = {
  key: string
  /** Whose work this is, over the first of its days. */
  whose?: string
  day: string
  rows: (Work | Batch)[]
  /** How many more there are than show. */
  more: number
}

/** The open chat's subagents that ended, those of one message of yours together. */
function inBatches(work: readonly Work[], asks: Asks): (Work | Batch)[] {
  const byAsk = new Map<string, Work[]>()
  for (const one of work) {
    const ask = one.helper && asks.of.get(one.helper.item)
    if (!ask) continue
    if (byAsk.has(ask.id)) byAsk.get(ask.id)!.push(one)
    else byAsk.set(ask.id, [one])
  }
  const rows: (Work | Batch)[] = []
  const taken = new Set<string>()
  for (const [ask, helpers] of byAsk) {
    if (helpers.length < BATCH) continue
    for (const one of helpers) taken.add(one.id)
    rows.push({
      id: `batch ${ask}`,
      chat: helpers[0]!.chat!,
      helpers: helpers.toSorted((a, b) => b.end - a.end || b.at - a.at),
      failed: helpers.filter((one) => one.helper?.state === 'failed').length,
      text: asks.textOf(ask),
      end: Math.max(...helpers.map((one) => one.end)),
    })
  }
  return [...rows, ...work.filter((one) => !taken.has(one.id))]
}

export function endedByDay(
  work: readonly Work[],
  here: string | null,
  now: number,
  asks: Asks,
  whole: ReadonlySet<string> = new Set(),
): DayWork[] {
  const ended = work.filter((one) => !one.running)
  const own =
    here === null
      ? []
      : inBatches(
          ended.filter((one) => one.chat === here),
          asks,
        )
  const others = own.length ? ended.filter((one) => one.chat !== here) : ended
  // With nothing of the open chat's, "Other chats" says so; with no chat open there is no other.
  const parts: [string, string | undefined, (Work | Batch)[]][] = [
    ['here', 'This chat', own],
    ['others', here === null ? undefined : 'Other chats', others],
  ]
  return parts.flatMap(([part, whose, list]) => {
    const groups: DayWork[] = []
    for (const row of list.toSorted((a, b) => b.end - a.end)) {
      const day = dayHead(Math.min(row.end, now), now)
      if (groups.at(-1)?.day !== day)
        groups.push({
          key: `${part} ${day}`,
          ...(whose && groups.length === 0 ? { whose } : {}),
          day,
          rows: [],
          more: 0,
        })
      groups.at(-1)!.rows.push(row)
    }
    for (const group of groups) {
      // One row more takes as much room as the button that would bring it.
      if (whole.has(group.key) || group.rows.length <= FIRST_ROWS + 1) continue
      group.more = group.rows.length - FIRST_ROWS
      group.rows = group.rows.slice(0, FIRST_ROWS)
    }
    return groups
  })
}
