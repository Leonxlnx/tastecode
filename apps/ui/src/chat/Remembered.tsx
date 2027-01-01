import { useEffect, useRef, useState } from 'react'
import type { Memory } from '@yolren/contracts'
import { MemoryIcon } from '../features/memories/MemoryIcon'
import {
  removeMemory,
  saveMemory,
  useHasMemory,
  useMemories,
  useMemory,
} from '../features/memories/memories'
import { reachable } from '../pages/focusReturn'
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
  const line = useRef<HTMLParagraphElement>(null)
  /** Undo was pressed here, not in Settings. */
  const undone = useRef(false)
  const gone = has && !now
  useEffect(() => {
    if (!gone || !undone.current) return
    undone.current = false
    // The keyboard was on the button that went: it goes on from here.
    if (!reachable(document.activeElement)) line.current?.focus({ preventScroll: true })
  }, [gone])
  return (
    <p
      className="yl-note f-kept"
      ref={line}
      tabIndex={gone ? -1 : undefined}
      title={gone ? kept.text : undefined}
    >
      <span className="f-kept__sign" aria-hidden>
        <MemoryIcon size={14} />
      </span>
      <span className="f-kept__words">
        {/* The same element whatever it says: a change of it is read out. */}
        <span role="status">
          {!has ? (
            text
          ) : now ? (
            <>
              Remembered for {whereOf(now, here)}: <span className="f-kept__text">{now.text}</span>
            </>
          ) : (
            'No longer remembered'
          )}
        </span>
        {has && now && (
          <Ways now={now} kept={kept} here={here} onUndo={() => void (undone.current = true)} />
        )}
      </span>
    </p>
  )
}

const whereOf = (now: Memory, here: string | undefined) =>
  now.project === undefined
    ? 'every project'
    : now.project === here
      ? 'this project'
      : placeName(now.project)

/** What can be done about it, and why that failed. */
function Ways({
  now,
  kept,
  here,
  onUndo,
}: {
  now: Memory
  kept: Memory
  here: string | undefined
  onUndo: () => void
}) {
  const { saving, failed } = useMemories()
  // Only what was asked here is answered here; Settings says it for itself.
  const [asked, setAsked] = useState(false)
  const everywhere = now.project === undefined
  const why = asked && !saving && failed?.id === now.id ? failed.why : undefined
  /** Once, until it is answered. The button only says so: one that is switched off loses the keyboard. */
  const ask = (run: () => void) => () => {
    if (saving) return
    setAsked(true)
    run()
  }
  const move = (project: string | undefined) =>
    ask(() => saveMemory({ id: now.id, text: now.text, project }))
  return (
    <>
      <span className="f-kept__acts">
        {everywhere
          ? here !== undefined && (
              <button type="button" aria-disabled={saving} onClick={move(here)}>
                Only this project
              </button>
            )
          : now.project === here && (
              <button type="button" aria-disabled={saving} onClick={move(undefined)}>
                For every project
              </button>
            )}
        {/* Changed in Settings since, it is the person's own sentence: it is not taken back here. */}
        {now.text === kept.text && (
          <button
            type="button"
            aria-disabled={saving}
            onClick={ask(() => {
              onUndo()
              removeMemory(now.id)
            })}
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
    </>
  )
}
