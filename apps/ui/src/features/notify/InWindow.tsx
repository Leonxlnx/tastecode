/**
 * What happened in another chat while the window is in front of you (here.ts): a small card at the
 * window's top right with the chat's name and the words a notification would have. A press opens
 * the chat (or the page in Settings it is about: places.ts); the cross puts it away, and so does
 * Escape while it has the focus. It goes by itself, never while the pointer or the focus is on it,
 * or while nobody is there to read it.
 */
import { useEffect, useRef } from 'react'
import { FailedIcon, WaitingIcon } from '../../icons'
import { Tip } from '../../Tip'
import { useLinger } from '../../linger'
import { CloseIcon } from '../../pages/NavIcons'
import { inFront } from './front'
import { dropHere, HERE_MS, useNotesHere, type HereKind, type HereNote } from './here'
import '../../styles/features/notify.css'

const OUT_MS = 160
/** What is left at least once the pointer went, or the window came back. */
const REST_MS = 2_500

const Mark = ({ kind }: { kind: HereKind }) =>
  kind === 'failed' ? <FailedIcon /> : kind === 'needs' ? <WaitingIcon /> : <i className="yl-dot" />

function Card({
  note,
  gone,
  onOpen,
  onLeave,
}: {
  note: HereNote
  gone: boolean
  onOpen: (tag: string) => void
  /** It is put away: the focus on it goes on. */
  onLeave: (card: HTMLElement | null) => void
}) {
  const card = useRef<HTMLDivElement>(null)
  const { tag, n, kind, action } = note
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
  const dismiss = () => {
    onLeave(card.current)
    away()
  }
  const words = (
    <>
      <span className="f-note__mark">
        <Mark kind={kind} />
      </span>
      <span className="f-note__title">{note.title}</span>
      <span className="f-note__body">{note.body}</span>
    </>
  )
  return (
    <div
      ref={card}
      className="f-note"
      data-kind={kind}
      data-gone={gone || undefined}
      inert={gone}
      // A press leaves the caret in the box you write in.
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        dismiss()
      }}
    >
      {action ? (
        <div className="f-note__open" data-with-action="">
          {words}
          <button
            className="yl-set__btn f-note__act"
            onClick={() => {
              dismiss()
              action.act()
            }}
          >
            {action.label}
          </button>
        </div>
      ) : (
        <button
          className="f-note__open"
          onClick={() => {
            away()
            onOpen(tag)
          }}
        >
          {words}
        </button>
      )}
      <button className="f-note__close" aria-label="Dismiss" onClick={dismiss}>
        <CloseIcon size={14} />
        <Tip label="Dismiss" end />
      </button>
    </div>
  )
}

/** `low`: Settings is open, whose close button is where they come up otherwise. */
export function NotesInWindow({
  onOpen,
  low = false,
}: {
  onOpen: (tag: string) => void
  low?: boolean
}) {
  const notes = useLinger(useNotesHere(), (note) => `${note.tag} ${note.n}`, OUT_MS)
  const all = useRef<HTMLDivElement>(null)
  const from = useRef<Element | null>(null)
  // To the next note, and from the last one back to where it came from.
  const leave = (card: HTMLElement | null) => {
    if (!card?.contains(document.activeElement)) return
    const next = [...(all.current?.querySelectorAll<HTMLElement>('.f-note:not([data-gone])') ?? [])]
      .find((one) => one !== card)
      ?.querySelector('button')
    const to = next ?? from.current
    if (to instanceof HTMLElement && to.isConnected) to.focus({ preventScroll: true })
  }
  return (
    // Always there, so a reader hears what comes into it.
    <div
      ref={all}
      className="f-notes"
      data-low={low || undefined}
      role="status"
      aria-label="Notifications"
      onFocus={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget
      }}
    >
      {notes.map(({ key, item, gone }) => (
        <div key={key} className="f-notes__slot" data-gone={gone || undefined}>
          <Card note={item} gone={gone} onOpen={onOpen} onLeave={leave} />
        </div>
      ))}
    </div>
  )
}
