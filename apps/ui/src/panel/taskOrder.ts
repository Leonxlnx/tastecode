/**
 * The order of the Tasks tool: what runs now, newest first; then what ended, newest first, the
 * open chat's own before the other chats', by day.
 */
import type { Task } from '../tasks'
import { WORDS } from '../locale'

/** As many of a group's rows show by themselves. */
export const FIRST_ROWS = 12

export type TaskGroup = {
  key: string
  /** Whose tasks these are, over the first of their days. */
  whose?: string
  day: string
  tasks: Task[]
  /** How many more there are than show. */
  more: number
}

const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0)

/** "Today", "Yesterday", "Dec 18", "Dec 18 2025". */
export function dayOf(at: number, now: number): string {
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  const day = new Date(at).toLocaleDateString(WORDS, { month: 'short', day: 'numeric' })
  const year = new Date(at).getFullYear()
  return year === new Date(now).getFullYear() ? day : `${day} ${year}`
}

const endOf = (task: Task) => task.ended ?? task.started

export const runningFirst = (tasks: readonly Task[]) =>
  tasks.filter((task) => task.status === 'running').sort((a, b) => b.started - a.started)

export function endedGroups(
  tasks: readonly Task[],
  here: string | null,
  now: number,
  whole: ReadonlySet<string> = new Set(),
): TaskGroup[] {
  const ended = tasks
    .filter((task) => task.status !== 'running')
    .sort((a, b) => endOf(b) - endOf(a) || b.started - a.started)
  const own = here === null ? [] : ended.filter((task) => task.chat === here)
  const others = own.length ? ended.filter((task) => task.chat !== here) : ended
  // With nothing of the open chat's, "Other chats" says so; with no chat open there is no other.
  const parts: [string, string | undefined, Task[]][] = [
    ['here', 'This chat', own],
    ['others', here === null ? undefined : 'Other chats', others],
  ]
  return parts.flatMap(([part, whose, list]) => {
    const groups: TaskGroup[] = []
    for (const task of list) {
      const day = dayOf(endOf(task), now)
      if (groups.at(-1)?.day !== day)
        groups.push({
          key: `${part} ${day}`,
          ...(whose && groups.length === 0 ? { whose } : {}),
          day,
          tasks: [],
          more: 0,
        })
      groups.at(-1)!.tasks.push(task)
    }
    for (const group of groups) {
      // One row more takes as much room as the button that would bring it.
      if (whole.has(group.key) || group.tasks.length <= FIRST_ROWS + 1) continue
      group.more = group.tasks.length - FIRST_ROWS
      group.tasks = group.tasks.slice(0, FIRST_ROWS)
    }
    return groups
  })
}
