import { useState } from 'react'
import type { Memory } from '@yolren/contracts'
import { MemoryIcon } from '../features/memories/MemoryIcon'
import {
  removeMemory,
  saveMemory,
  useHasMemory,
  useMemories,
  useMemory,
} from '../features/memories/memories'
import { placeName } from '../workspace'
import { useSummary } from './store'
import '../styles/features/kept.css'

/**
 * The line that says something was kept in memory: what, where it holds, the way to have it hold in
 * every project or only in this one, and Undo. It says what is true now, also in a chat opened a
 * week later: what was changed or moved in Settings is said as it is there, and what is gone is no
 * longer remembered. A server that is not read yet, or keeps no memory, leaves the words as they were.
 *
 * Nothing here is asked per streamed piece: the line is drawn again only when what is remembered
 * changes.
 */
export function Remembered({
  text,
  kept,
  chat,
}: {
  text: string
  kept: Memory
  chat?: string | undefined
}) {
  const now = useMemory(kept.id)
  const has = useHasMemory()
  const cwd = useSummary(chat ?? null)?.cwd
  const here = kept.project ?? (cwd || undefined)
  if (!has)
    return (
      <p className="yl-note f-kept">
        <Sign />
        <span className="f-kept__words">{text}</span>
      </p>
    )
  if (!now)
    return (
      <p className="yl-note f-kept" role="status" title={kept.text}>
        <Sign />
        <span className="f-kept__words">No longer remembered</span>
      </p>
    )
  return <Held now={now} kept={kept} here={here} />
}

const Sign = () => (
  <span className="f-kept__sign" aria-hidden>
    <MemoryIcon size={14} />
  </span>
)

function Held({ now, kept, here }: { now: Memory; kept: Memory; here: string | undefined }) {
  const { saving, failed } = useMemories()
  // Only what was asked here is answered here; Settings says it for itself.
  const [asked, setAsked] = useState(false)
  const everywhere = now.project === undefined
  const where = everywhere
    ? 'every project'
    : now.project === here
      ? 'this project'
      : placeName(now.project!)
  const why = asked && !saving && failed?.id === now.id ? failed.why : undefined
  const move = (project: string | undefined) => {
    setAsked(true)
    saveMemory({ id: now.id, text: now.text, project })
  }
  return (
    <p className="yl-note f-kept">
      <Sign />
      <span className="f-kept__words">
        <span>
          Remembered for {where}: <span className="f-kept__text">{now.text}</span>
        </span>
        <span className="f-kept__acts">
          {everywhere
            ? here !== undefined && (
                <button type="button" disabled={saving} onClick={() => move(here)}>
                  Only this project
                </button>
              )
            : now.project === here && (
                <button type="button" disabled={saving} onClick={() => move(undefined)}>
                  For every project
                </button>
              )}
          {/* Changed in Settings since, it is the person's own sentence: it is not taken back here. */}
          {now.text === kept.text && (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setAsked(true)
                removeMemory(now.id)
              }}
            >
              Undo
            </button>
          )}
        </span>
        {why && (
          <span className="f-kept__why" role="alert">
            {why}
          </span>
        )}
      </span>
    </p>
  )
}
