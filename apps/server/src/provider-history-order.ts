import type { DomainEvent } from '@harness/contracts'

type Entry = { seq: number; event: DomainEvent }

/** The turn a row is shown in. A row that names none belongs to the turn before it. */
export function orderedTurnId(event: DomainEvent): string | undefined {
  if (event.type === 'turn.started') return event.turn.id
  if (event.type === 'item.started' || event.type === 'item.completed') return event.item.turnId
  return 'turnId' in event ? event.turnId : undefined
}

/** Provider turns may predate local ones even though they were discovered later. */
export function orderProviderHistory(entries: Entry[]): Entry[] {
  if (
    !entries.some(
      ({ event }) => event.type === 'turn.started' && event.turn.id.startsWith('import:'),
    )
  )
    return entries
  type Group = { at: number; start: Entry[]; entries: Entry[]; end: Entry[] }
  const groups = new Map<string, Group>()
  const leading: Entry[] = []
  let current: string | undefined
  for (const entry of entries) {
    const event = entry.event
    const id = orderedTurnId(event)
    if (id) current = id
    if (event.type === 'thread.started' || !current) {
      leading.push(entry)
      continue
    }
    let group = groups.get(current)
    if (!group) {
      group = { at: Number.MAX_SAFE_INTEGER, start: [], entries: [], end: [] }
      groups.set(current, group)
    }
    if (event.type === 'turn.started') group.at = event.turn.createdAt
    else if (
      group.at === Number.MAX_SAFE_INTEGER &&
      (event.type === 'item.completed' || event.type === 'item.started')
    )
      group.at = event.item.createdAt
    // An imported turn that was read again can have its start or end written on the wrong side
    // of it. One run here stays as it was written: its prompt can come before its start.
    const imported = current.startsWith('import:')
    if (imported && event.type === 'turn.started') group.start.push(entry)
    else if (imported && event.type === 'turn.completed') group.end.push(entry)
    else group.entries.push(entry)
  }
  const result = [
    ...leading,
    ...[...groups.values()]
      .sort((a, b) => a.at - b.at)
      .flatMap((group) => [...group.start, ...group.entries, ...group.end]),
  ]
  // The tail remains the durable watermark even when display order differs.
  const last = result.at(-1)
  if (last)
    result[result.length - 1] = {
      ...last,
      seq: entries.reduce((max, entry) => Math.max(max, entry.seq), 0),
    }
  return result
}
