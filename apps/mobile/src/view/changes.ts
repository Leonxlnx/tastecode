import type { Item, ResultOf } from '@harness/contracts'
import { ThreadModel, type ThreadView } from '../state/thread-model'
import { buildRows, rowView } from './thread'

export function transcriptRows(view: ThreadView) {
  return buildRows(view).map((row) => rowView(row, view))
}

/** Native agents live on their parent's tool rows. Syntax agents can also be on older pages. */
export function agentList(
  saved: ResultOf<'thread.subagents'>['subagents'],
  items: readonly Item[],
  readsNative: boolean,
) {
  const byItem = new Map(saved.map((entry) => [entry.itemId, entry]))
  for (const { id, createdAt, subagent } of items) {
    if (subagent && !byItem.has(id)) byItem.set(id, { itemId: id, createdAt, subagent })
  }
  return Array.from(byItem.values())
    .filter(({ subagent }) => !subagent.check)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(({ itemId, subagent }) => ({
      itemId,
      id: subagent.id,
      title: subagent.name || 'Subagent',
      detail: subagent.description,
      summary: subagent.summary,
      state: subagent.state,
      child: subagent.threadId,
      readable: !!subagent.threadId || (readsNative && !subagent.provider),
    }))
}

export function savedRows(items: Item[]) {
  return transcriptRows({ ...new ThreadModel().view(), items })
}
