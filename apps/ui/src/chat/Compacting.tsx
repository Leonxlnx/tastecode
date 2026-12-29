import { useState, type ReactNode } from 'react'
import { runningLook } from '../chats'
import { CollapseIcon, FailedIcon, RunningIcon } from '../icons'
import { compactionWords, type Compaction } from './compaction'
import { took } from './store'

/**
 * A compaction in the column (compaction.ts): a mark and a few words in its middle, where the
 * chat's own notices stand, and nothing to copy or fork. The line that says it runs is the line
 * that says how it went: its words change where they stand.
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
      className="yl-note yl-compact"
      data-item={item.id}
      data-tone={item.state === 'failed' ? 'warn' : undefined}
      data-seen={seen || undefined}
      data-live={live || undefined}
      title={item.keep ? `Asked to keep: ${item.keep}` : undefined}
    >
      <span className="yl-compact__mark">
        {live ? (
          <RunningIcon {...runningLook(chat)} />
        ) : item.state === 'failed' ? (
          <FailedIcon size={14} />
        ) : (
          <CollapseIcon size={14} />
        )}
      </span>
      <span key={item.state} className="yl-compact__words" role="status">
        {compactionWords(item, took)}
      </span>
      {live && children}
    </p>
  )
}
