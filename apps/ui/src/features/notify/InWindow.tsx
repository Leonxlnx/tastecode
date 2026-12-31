/**
 * What happened in another chat while the window is in front of you (here.ts): a small card at the
 * window's top right with the chat's name and the words a notification would have. A press opens
 * the chat (or the page in Settings it is about: places.ts); the cross puts it away, and so does Escape while it has the focus. It goes by itself,
 * never while the pointer or the focus is on it, or while nobody is there to read it.
 */
import { useEffect, useRef } from 'react'
import { FailedIcon, WaitingIcon } from '../../icons'
import { Tip } from '../../Tip'
import { useLinger } from '../../linger'
import { CloseIcon } from '../../pages/NavIcons'
import type { NewsKind } from './choices'
import { inFront } from './front'
import { dropHere, HERE_MS, useNotesHere, type HereNote } from './here'
import '../../styles/features/notify.css'

const OUT_MS = 160
/** What is left at least once the pointer went, or the window came back. */
const REST_MS = 2_500

const Mark = ({ kind }: { kind: NewsKind }) =>
  kind === 'failed' ? <FailedIcon /> : kind === 'needs' ? <WaitingIcon /> : <i className="yl-dot" />

function Card({
  note,
  gone,
  onOpen,
}: {
  note: HereNote
  gone: boolean
  onOpen: (tag: string) => void
}) {
  const card = useRef<HTMLDivElement>(null)
  const { tag, n, kind } = note
  useEffect(() => {
    if (gone) return
    const go = () => {
      const at = card.current
      const held = at?.matches(':hover') || at?.contains(document.activeElement)
      if (inFront() && !held) dropHere(tag, n)
      else timer = setTimeout(go, REST_MS)
    }
    let timer = setTimeout(go, HERE_MS[kind])
    return () => clearTimeout(timer)
  }, [gone, tag, n, kind])
  const away = () => dropHere(tag, n)
  return (
    <div
      ref={card}
      className="f-note"
      data-kind={kind}
      data-gone={gone || undefined}
      inert={gone}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        away()
      }}
    >
      <button
        className="f-note__open"
        onClick={() => {
          away()
          onOpen(tag)
        }}
      >
        <span className="f-note__mark">
          <Mark kind={kind} />
        </span>
        <span className="f-note__title">{note.title}</span>
        <span className="f-note__body">{note.body}</span>
      </button>
      <button className="f-note__close" aria-label="Dismiss" onClick={away}>
        <CloseIcon size={14} />
        <Tip label="Dismiss" end />
      </button>
    </div>
  )
}

export function NotesInWindow({ onOpen }: { onOpen: (tag: string) => void }) {
  const notes = useLinger(useNotesHere(), (note) => `${note.tag} ${note.n}`, OUT_MS)
  return (
    // Always there, so a reader hears what comes into it.
    <div className="f-notes" role="status" aria-label="Notifications">
      {notes.map(({ key, item, gone }) => (
        <div key={key} className="f-notes__slot" data-gone={gone || undefined}>
          <Card note={item} gone={gone} onOpen={onOpen} />
        </div>
      ))}
    </div>
  )
}
