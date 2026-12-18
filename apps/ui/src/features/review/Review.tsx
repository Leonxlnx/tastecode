/**
 * Line comments in Changes (panel/Changes.tsx): press a line's number in a file's diff, or drag
 * over the numbers for a range, and a box opens under it; Enter keeps the comment, Esc lets it
 * go. Kept comments sit under their lines (Edit, Remove) and gather as the chat's pending
 * review: a row over the commit box counts them and sends them to the chat as one message
 * (comments.ts writes it), then they're gone. Shift and a number widens the open box's range.
 *
 * Only with a chat on the card: the comments are that chat's, kept as its unsent draft is.
 * The diff stays his; this adds the number as a button, a picked range's shade, and what
 * goes under a line. Styles: styles/features/review.css.
 */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as Pressed,
  type ReactNode,
} from 'react'
import { sendMessage, useChatInfo, useCurrentChat } from '../../chat/store'
import '../../styles/features/review.css'
import { Tip } from '../../Tip'
import {
  addComment,
  changeComment,
  clearReview,
  leftOf,
  lineKey,
  pathsFrom,
  removeComment,
  reviewMessage,
  spanOf,
  useReview,
  type LineComment,
  type Quoted,
} from './comments'

/** A line of Changes' diff, as its `parse` gives it. */
export type DiffLine = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; n?: number }

/** The words of line comments, in one place. */
export const REVIEW_WORDS = {
  placeholder: 'Comment',
  comment: 'Comment',
  save: 'Save',
  cancel: 'Cancel',
  edit: 'Edit',
  remove: 'Remove',
  send: 'Send',
  discard: 'Discard',
  on: (lines: Quoted[]) => {
    const { first, last, removed } = spanOf(lines)
    const span = first === last ? `Line ${first}` : `Lines ${first}–${last}`
    return removed ? `Removed ${span.toLowerCase()}` : span
  },
  /** Under a comment whose file Changes no longer lists: the file, then its lines. */
  in: (file: string, lines: Quoted[]) => `${file} · ${REVIEW_WORDS.on(lines)}`,
  /** The group of those comments, for a screen reader. */
  left: (n: number) => `${n === 1 ? 'A comment' : `${n} comments`} on files no longer in Changes`,
  number: (n: number) => `Comment on line ${n}`,
  count: (n: number) => `${n} ${n === 1 ? 'comment' : 'comments'}`,
  /** Short enough for a 320 px panel ("Discard these 12 comments?" was cut off). */
  ask: (n: number) => `Discard ${n} ${n === 1 ? 'comment' : 'comments'}?`,
  sendHint: 'Send to the chat',
} as const

const commentable = (line: DiffLine | undefined): line is DiffLine & Quoted =>
  !!line && line.kind !== 'hunk' && line.kind !== 'note' && line.n !== undefined

/** The lines a range takes in, from its first index to its last (headers left out). */
const quotedIn = (lines: readonly DiffLine[], from: number, to: number): Quoted[] =>
  lines
    .slice(Math.min(from, to), Math.max(from, to) + 1)
    .filter(commentable)
    .map(({ kind, n, text }) => ({ kind, n, text }))

/** `again`: the box was open before (another chat, its file folded), not opened just now. */
type Box = { from: number; to: number; edit?: string; text: string; again?: boolean }

/**
 * Boxes open and not yet kept or let go, by chat and file. A box stays with its chat: away to
 * another chat and back, or with its file folded and opened again, it is there with what was
 * typed, as a chat box's unsent words are. Held for this window's life.
 */
const unsent = new Map<string, Box>()

/**
 * What a file's diff needs to take comments on its lines; null with no chat on the card.
 * `marks(lines)` is called once per drawing with the lines drawn.
 */
export function useLineComments(file: string) {
  const chat = useCurrentChat()
  const review = useReview(chat)
  const place = chat ? `${chat}\n${file}` : null
  const unsentAt = (at: string | null) => {
    const left = at ? unsent.get(at) : undefined
    return left ? { ...left, again: true } : null
  }
  const [held, setHeld] = useState<{ place: string | null; box: Box | null }>(() => ({
    place,
    box: unsentAt(place),
  }))
  // Another chat, another review: its own box, if it left one open.
  if (held.place !== place) setHeld({ place, box: unsentAt(place) })
  const box = held.place === place ? held.box : unsentAt(place)
  const setBox = (next: Box | null) => {
    if (!place) return
    if (next) unsent.set(place, next)
    else unsent.delete(place)
    setHeld({ place, box: next })
  }
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)
  const dragging = useRef<{ from: number; to: number } | null>(null)
  const unhook = useRef<(() => void) | null>(null)

  useEffect(() => () => unhook.current?.(), [])

  if (!chat) return null
  const mine = review.filter((one) => one.file === file)

  const open = (from: number, to: number) =>
    setBox({ from: Math.min(from, to), to: Math.max(from, to), text: '' })

  const press = (at: number, e: Pressed<HTMLButtonElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (e.shiftKey && box && !box.edit) {
      setBox({ ...box, from: Math.min(box.from, at), to: Math.max(box.to, at) })
      return
    }
    const diff = e.currentTarget.closest('.yl-diff')
    dragging.current = { from: at, to: at }
    setDrag(dragging.current)
    const move = (ev: PointerEvent) => {
      const over = document
        .elementFromPoint(ev.clientX, ev.clientY)
        ?.closest<HTMLElement>('[data-at]')
      if (!over || over.closest('.yl-diff') !== diff || !dragging.current) return
      const to = Number(over.dataset.at)
      if (to === dragging.current.to) return
      dragging.current = { ...dragging.current, to }
      setDrag(dragging.current)
    }
    const up = () => {
      const done = dragging.current
      stop()
      if (done) open(done.from, done.to)
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      dragging.current = null
      unhook.current = null
      setDrag(null)
    }
    unhook.current?.()
    unhook.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
  }

  // From the keyboard (a click with no pointer): the same as pressing it.
  const keyed = (at: number, e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0) return
    if (e.shiftKey && box && !box.edit)
      setBox({ ...box, from: Math.min(box.from, at), to: Math.max(box.to, at) })
    else open(at, at)
  }

  return {
    count: review.length,
    marks(lines: readonly DiffLine[]) {
      const index = new Map<string, number>()
      lines.forEach((line, i) => {
        if (commentable(line)) index.set(lineKey(line), i)
      })
      const under = new Map<number, LineComment[]>()
      const rest: LineComment[] = []
      for (const comment of mine) {
        const first = index.get(lineKey(comment.lines[0]!))
        const last = index.get(lineKey(comment.lines[comment.lines.length - 1]!))
        if (first === undefined || last === undefined || first > last) rest.push(comment)
        else under.set(last, [...(under.get(last) ?? []), comment])
      }
      const editing = box?.edit ? review.find((one) => one.id === box.edit) : undefined
      const span = drag ?? (box && !box.edit ? box : null)
      const picked = (i: number) =>
        span !== null && i >= Math.min(span.from, span.to) && i <= Math.max(span.from, span.to)

      const card = (comment: LineComment, at?: number) =>
        editing?.id === comment.id ? (
          <CommentBox
            key={comment.id}
            lines={comment.lines}
            text={box!.text}
            editing
            back={at}
            still={box!.again}
            onText={(text) => setBox({ ...box!, text })}
            onSave={(text) => {
              changeComment(chat, comment.id, text)
              setBox(null)
            }}
            onCancel={() => setBox(null)}
          />
        ) : (
          <CommentCard
            key={comment.id}
            comment={comment}
            onEdit={() => setBox({ from: -1, to: -1, edit: comment.id, text: comment.text })}
            onRemove={() => removeComment(chat, comment.id)}
          />
        )

      const newBox = () => {
        if (!box || box.edit) return null
        const quoted = quotedIn(lines, box.from, box.to)
        if (quoted.length === 0) return null
        return (
          <CommentBox
            key="new"
            lines={quoted}
            text={box.text}
            back={box.to}
            still={box.again}
            onText={(text) => setBox({ ...box, text })}
            onSave={(text) => {
              addComment(chat, file, quoted, text)
              setBox(null)
            }}
            onCancel={() => setBox(null)}
          />
        )
      }

      return {
        /** The number of a line that takes a comment, as a button; null for a header. */
        number(line: DiffLine, at: number): ReactNode {
          if (!commentable(line)) return null
          return (
            <button
              type="button"
              className="yl-diff__n f-review-n yl-hov"
              data-at={at}
              aria-label={REVIEW_WORDS.number(line.n)}
              onPointerDown={(e) => press(at, e)}
              onClick={(e) => keyed(at, e)}
            >
              {line.n}
            </button>
          )
        },
        /** Set on a line in the range being picked or commented on. */
        picked: (at: number) => (picked(at) ? '' : undefined),
        /** What goes under a line: its comments, then the open box when it ends here. */
        under(at: number): ReactNode {
          const cards = under.get(at)?.map((comment) => card(comment, at))
          const opened = box && !box.edit && Math.max(box.from, box.to) === at ? newBox() : null
          if (!cards && !opened) return null
          return (
            <>
              {cards}
              {opened}
            </>
          )
        },
        /** Comments whose lines aren't in the diff as drawn now, after its last line. */
        rest: rest.length > 0 ? <>{rest.map((comment) => card(comment))}</> : null,
      }
    },
  }
}

function CommentBox({
  lines,
  text,
  editing,
  back,
  still,
  onText,
  onSave,
  onCancel,
}: {
  lines: Quoted[]
  text: string
  editing?: boolean
  /** The line whose number has the focus back once the box goes. */
  back?: number | undefined
  /** It was open before and comes back: it doesn't take the focus. */
  still?: boolean | undefined
  onText: (text: string) => void
  onSave: (text: string) => void
  onCancel: () => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const box = field.current
    if (!box || still) return
    box.focus()
    box.setSelectionRange(box.value.length, box.value.length)
  }, [])
  const ready = text.trim().length > 0
  // The box goes: the focus goes back to its line's number.
  const close = (then: () => void) => {
    const diff = field.current?.closest('.yl-diff')
    then()
    if (back === undefined || !diff) return
    requestAnimationFrame(() =>
      diff.querySelector<HTMLElement>(`[data-at="${back}"]`)?.focus({ preventScroll: true }),
    )
  }
  const save = () => {
    if (ready) close(() => onSave(text.trim()))
  }
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      save()
    } else if (e.key === 'Escape') {
      // The box goes, not the chat's turn (ChatView stops a turn on Escape).
      e.preventDefault()
      e.stopPropagation()
      close(onCancel)
    }
  }
  const where = REVIEW_WORDS.on(lines)
  return (
    <form
      className="yl-side__box f-review-box"
      aria-label={`${REVIEW_WORDS.comment}: ${where}`}
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <textarea
        ref={field}
        className="yl-side__field"
        value={text}
        rows={1}
        placeholder={REVIEW_WORDS.placeholder}
        aria-label={`${REVIEW_WORDS.comment}: ${where}`}
        spellCheck
        onChange={(e) => onText(e.target.value)}
        onKeyDown={keys}
      />
      <div className="yl-side__tools f-review-tools">
        <span className="f-review-where">{where}</span>
        <span className="yl-side__gap" />
        <button type="button" className="yl-set__btn" onClick={() => close(onCancel)}>
          {REVIEW_WORDS.cancel}
        </button>
        <button className="yl-set__btn" data-ink="" disabled={!ready}>
          {editing ? REVIEW_WORDS.save : REVIEW_WORDS.comment}
        </button>
      </div>
    </form>
  )
}

function CommentCard({
  comment,
  where = REVIEW_WORDS.on(comment.lines),
  onEdit,
  onRemove,
}: {
  comment: LineComment
  /** Where it is, under its words; its lines by default. */
  where?: string
  onEdit: () => void
  onRemove: () => void
}) {
  return (
    <div className="f-review-card" role="note" aria-label={where}>
      <p className="f-review-text">{comment.text}</p>
      <div className="f-review-foot">
        <span className="f-review-where">{where}</span>
        <span className="yl-side__gap" />
        <button type="button" className="yl-set__btn" onClick={onEdit}>
          {REVIEW_WORDS.edit}
        </button>
        <button type="button" className="yl-set__btn" onClick={onRemove}>
          {REVIEW_WORDS.remove}
        </button>
      </div>
    </div>
  )
}

/**
 * The comments on files Changes no longer lists (committed, or the change undone): no diff to
 * sit under, so they sit after the list, each saying its file, with Edit and Remove as under a
 * line. Without this they were counted and sent but drawn nowhere. `files`: what Changes lists.
 */
export function LeftComments({
  files,
  empty,
}: {
  files: readonly string[]
  /**
   * What the pane shows with nothing listed (its `Empty`, a full pane high): with such comments
   * it is held to its own height, so they show under it rather than a pane's height further down.
   */
  empty?: ReactNode
}) {
  const chat = useCurrentChat()
  const review = useReview(chat)
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const left = chat ? leftOf(review, files) : []
  if (!chat || left.length === 0) return empty ?? null
  return (
    <>
      {empty && <div>{empty}</div>}
      <LeftCards chat={chat} left={left} editing={editing} setEditing={setEditing} />
    </>
  )
}

function LeftCards({
  chat,
  left,
  editing,
  setEditing,
}: {
  chat: string
  left: LineComment[]
  editing: { id: string; text: string } | null
  setEditing: (next: { id: string; text: string } | null) => void
}) {
  return (
    <div className="f-review-left" role="group" aria-label={REVIEW_WORDS.left(left.length)}>
      {left.map((comment) =>
        editing?.id === comment.id ? (
          <CommentBox
            key={comment.id}
            lines={comment.lines}
            text={editing.text}
            editing
            onText={(text) => setEditing({ id: comment.id, text })}
            onSave={(text) => {
              changeComment(chat, comment.id, text)
              setEditing(null)
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <CommentCard
            key={comment.id}
            comment={comment}
            where={REVIEW_WORDS.in(comment.file, comment.lines)}
            onEdit={() => setEditing({ id: comment.id, text: comment.text })}
            onRemove={() => removeComment(chat, comment.id)}
          />
        ),
      )}
    </div>
  )
}

/**
 * The chat's pending review, over the commit box: how many comments, Discard (asked in place)
 * and Send, which puts them in the chat as one message. Pressing the count opens the files
 * they're on. `root` is the repository Changes lists and `folder` the chat's own: the message
 * writes each file as seen from the folder, where the chat's agent works.
 */
export function ReviewBar({
  root,
  folder,
  onShow,
}: {
  root?: string | null | undefined
  folder?: string | null | undefined
  onShow: (files: string[]) => void
}) {
  const chat = useCurrentChat()
  const review = useReview(chat)
  const info = useChatInfo(chat)
  const [asking, setAsking] = useState(false)
  const n = review.length
  useEffect(() => {
    if (n === 0) setAsking(false)
  }, [n])
  if (!chat || n === 0) return null

  const send = () => {
    if (!info) return
    sendMessage(chat, [{ text: reviewMessage(review, pathsFrom(root, folder)) }], info.setup)
    clearReview(chat)
  }

  return (
    <section className="f-review-bar" aria-label="Pending review">
      {asking ? (
        <>
          <span className="f-review-ask">{REVIEW_WORDS.ask(n)}</span>
          <span className="yl-side__gap" />
          <button className="yl-set__btn" onClick={() => setAsking(false)}>
            {REVIEW_WORDS.cancel}
          </button>
          <button
            className="yl-set__btn"
            data-ink=""
            onClick={() => {
              setAsking(false)
              clearReview(chat)
            }}
          >
            {REVIEW_WORDS.discard}
          </button>
        </>
      ) : (
        <>
          <button
            className="f-review-count yl-hov"
            onClick={() => onShow([...new Set(review.map((one) => one.file))])}
          >
            {REVIEW_WORDS.count(n)}
          </button>
          <span className="yl-side__gap" />
          <button className="yl-set__btn" onClick={() => setAsking(true)}>
            {REVIEW_WORDS.discard}
          </button>
          <button className="yl-set__btn yl-tipped" data-ink="" disabled={!info} onClick={send}>
            {REVIEW_WORDS.send}
            <Tip label={REVIEW_WORDS.sendHint} above end />
          </button>
        </>
      )}
    </section>
  )
}
