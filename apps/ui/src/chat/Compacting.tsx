import { useState, type ReactNode } from 'react'
import { runningLook } from '../chats'
import { RunningIcon } from '../icons'
import { compactionWords, type Compaction } from './compaction'
import { took } from './store'

/**
 * A compaction in the column (compaction.ts): a few words on the column's edge, in the look of the
 * other lines of the agent's work, and nothing to copy or fork. Only while it runs does it have a
 * mark, hung into the margin as the working line's is. The line that says it runs is the line that
 * says how it went: its words change where they stand.
 */
export function Compacting({
  chat,
  item,
  live,
  children,
}: {
  chat: string
  item: Compaction
  /** It runs now, in a chat that is up. */
  live: boolean
  /** For how long, while it does. */
  children?: ReactNode
}) {
  // Seen running here: only then does how it went come in; in a chat just opened it stands.
  const [seen] = useState(live)
  return (
    <p
      className="yl-compact"
      data-item={item.id}
      data-state={item.state}
      data-seen={seen || undefined}
      data-live={live || undefined}
      title={item.keep ? `Asked to keep: ${item.keep}` : undefined}
    >
      {live && (
        <span className="yl-compact__mark">
          <RunningIcon {...runningLook(chat)} />
        </span>
      )}
      <span key={item.state} className="yl-compact__words" role="status">
        {compactionWords(item, took)}
      </span>
      {live && children}
    </p>
  )
}
