/** Over the chat box while the agent works: another chat changes files in the same folder now. */
import { useState } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { WarningIcon } from '../icons'
import { useSummary } from './store'

export function BesideRow({ chat, onOpen }: { chat: ChatSummary; onOpen: (chat: string) => void }) {
  const beside = chat.state === 'running' || chat.state === 'waiting' ? chat.beside : undefined
  const other = useSummary(beside?.[0] ?? '')
  // The words stay while the row folds away.
  const [last, setLast] = useState<{ id: string; words: string } | null>(null)
  if (other && beside) {
    const more = beside.length - 1
    const words = `Also changing files in this folder: ${other.title || 'New chat'}${more ? ` and ${more} more` : ''}`
    if (last?.id !== other.id || last.words !== words) setLast({ id: other.id, words })
  }
  const shown = !!other
  return (
    <div className="yl-acc" data-open={shown || undefined} inert={!shown}>
      <div className="yl-acc__inner">
        {last && (
          <div className="yl-now" role="status">
            <span className="yl-now__mark">
              <WarningIcon size={14} />
            </span>
            <span className="yl-now__doing" title={last.words}>
              {last.words}
            </span>
            <span className="yl-thread__gap" />
            <button className="yl-now__stop yl-hov" onClick={() => onOpen(last.id)}>
              Open
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
