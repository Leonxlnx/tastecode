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
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as Pressed,
  type ReactNode,
  type RefObject,
} from 'react'
import { withTier } from '../../chat/setupTier'
import { sendMessage, useChatInfo, useCurrentChat } from '../../chat/store'
import { Gliding } from '../../Gliding'
import '../../styles/features/review.css'
import { Tip } from '../../Tip'
import {
  addComment,
  changeComment,
  clearReview,
  leftOf,
  pathsFrom,
  removeComment,
  reviewMessage,
  rowsFor,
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
  /** On a box whose lines are no longer in the diff as they were. */
  changed: (lines: Quoted[]) => `${REVIEW_WORDS.on(lines)} · changed since`,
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

/** How many lines before and after the picked ones are remembered, to tell equal lines apart. */
const NEAR = 3

/**
 * The lines a box is about, by their words: the diff is read again while the box is open, or
 * drawn with other lines around them (only what's new, all of it), and other lines may stand at
 * their place by then. `before` starts at the nearest line.
 */
type Picked = { quoted: Quoted[]; before: string[]; after: string[] }

function pickedIn(lines: readonly DiffLine[], one: number, other: number): Picked {
  const from = Math.min(one, other)
  const to = Math.max(one, other)
  const texts = (some: readonly DiffLine[]) => some.filter(commentable).map((line) => line.text)
  return {
    quoted: quotedIn(lines, from, to),
    before: texts(lines.slice(0, from)).slice(-NEAR).reverse(),
    after: texts(lines.slice(to + 1)).slice(0, NEAR),
  }
}

/** Where the picked lines stand in the diff as it is now; null once they are changed or gone. Of
    equal ones, those with the same lines around them, then the nearest: another number and none
    of those still near them make it another line, which only reads the same (a lone bracket). */
function placeOf(lines: readonly DiffLine[], { quoted, before, after }: Picked) {
  const first = quoted[0]
  if (!first) return null
  const own = lines.flatMap((line, at) => (commentable(line) ? [{ line, at }] : []))
  const same = (at: number, line: Quoted) =>
    own[at]?.line.kind === line.kind && own[at].line.text === line.text
  let best: { start: number; around: number; far: number } | undefined
  for (const [start, { line }] of own.entries()) {
    if (!same(start, first) || !quoted.every((one, i) => same(start + i, one))) continue
    const around =
      before.filter((text, i) => own[start - 1 - i]?.line.text === text).length +
      after.filter((text, i) => own[start + quoted.length + i]?.line.text === text).length
    const far = Math.abs(line.n - first.n)
    if (!best || around > best.around || (around === best.around && far < best.far))
      best = { start, around, far }
  }
  if (!best) return null
  const { start, far } = best
  const end = start + quoted.length
  // A line that came in between moves the others along: they count wherever near it they are.
  const near = [...own.slice(Math.max(0, start - NEAR), start), ...own.slice(end, end + NEAR)]
  const known = [...before, ...after]
  if (far > 0 && known.length > 0 && !near.some(({ line }) => known.includes(line.text)))
    return null
  return { from: own[start]!.at, to: own[end - 1]!.at }
}

/** `again`: the box was open before (another chat, its file folded), not opened just now.
    `part`: its lines were picked where only what's new in the file was drawn. */
type Box = Picked & { id: string; edit?: string; text: string; again?: boolean; part?: boolean }

let boxes = 0
const NO_LINES: Picked = { quoted: [], before: [], after: [] }

/** Where the caret was in a box that is drawn at another line now; null: the focus was not in it.
    `take`: it goes there because more lines were picked, and has the focus there. */
type Caret = { id: string; at: [start: number, end: number] | null; take?: boolean }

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
  const caret = useRef<Caret | null>(null)

  useEffect(() => () => unhook.current?.(), [])
  // It comes back with its chat without the focus, whatever it had as it went.
  useEffect(() => () => void (caret.current = null), [place])

  if (!chat) return null
  const mine = review.filter((one) => one.file === file)

  type Drawn = {
    lines: readonly DiffLine[]
    part: boolean
    here: { from: number; to: number } | null
  }
  const open = ({ lines, part }: Drawn, from: number, to: number) =>
    setBox({ ...pickedIn(lines, from, to), id: `box-${++boxes}`, text: '', part })
  /** Shift and a number: the open box's range reaches to that line. */
  const widen = ({ lines, part, here }: Drawn, at: number, from: Box) => {
    // It goes under that line, and has the focus there.
    if (!here || at > here.to) caret.current = { id: from.id, at: null, take: true }
    setBox({
      ...from,
      ...pickedIn(lines, Math.min(here?.from ?? at, at), Math.max(here?.to ?? at, at)),
      part,
    })
  }

  const press = (drawn: Drawn, at: number, e: Pressed<HTMLButtonElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (e.shiftKey && box && !box.edit) return widen(drawn, at, box)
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
      if (done) open(drawn, done.from, done.to)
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
  const keyed = (drawn: Drawn, at: number, e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0) return
    if (e.shiftKey && box && !box.edit) widen(drawn, at, box)
    else open(drawn, at, at)
  }

  return {
    count: review.length,
    /** `whole`: every line of the diff, when only the first of them are drawn. `part`: the diff
        has only what's new in the file. */
    marks(lines: readonly DiffLine[], whole: readonly DiffLine[] = lines, part = false) {
      const under = new Map<number, LineComment[]>()
      const rest: LineComment[] = []
      for (const comment of mine) {
        const rows = rowsFor(comment.lines, lines)
        if (!rows) rest.push(comment)
        else under.set(rows.to, [...(under.get(rows.to) ?? []), comment])
      }
      const editing = box?.edit ? review.find((one) => one.id === box.edit) : undefined
      const here = box && !box.edit ? placeOf(whole, box) : null
      const drawn: Drawn = { lines, part, here }
      const span = drag ?? here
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
            id={box!.id}
            caret={caret}
            onText={(text) => setBox({ ...box!, text, again: false })}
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
            onEdit={() =>
              setBox({
                ...NO_LINES,
                id: `box-${++boxes}`,
                edit: comment.id,
                text: comment.text,
              })
            }
            onRemove={() => removeComment(chat, comment.id)}
          />
        )

      const newBox = () => {
        if (!box || box.edit) return null
        // Its lines as they are numbered now, or as they were when they are gone. Where the
        // diff shows other lines than the one they were picked in, they need not have changed.
        const quoted = here ? quotedIn(whole, here.from, here.to) : box.quoted
        const gone = !here && box.part === part
        if (quoted.length === 0) return null
        return (
          <CommentBox
            key={box.id}
            lines={quoted}
            {...(gone ? { where: REVIEW_WORDS.changed(quoted) } : {})}
            text={box.text}
            back={here?.to}
            still={box.again}
            id={box.id}
            caret={caret}
            onText={(text) => setBox({ ...box, text, again: false })}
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
              onPointerDown={(e) => press(drawn, at, e)}
              onClick={(e) => keyed(drawn, at, e)}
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
          const opened = here?.to === at ? newBox() : null
          if (!cards && !opened) return null
          return (
            <>
              {cards}
              {opened}
            </>
          )
        },
        /** Comments, and the open box, whose lines aren't in the diff as drawn now, after its
            last line. */
        rest: (
          <>
            {rest.map((comment) => card(comment))}
            {(!here || here.to >= lines.length) && newBox()}
          </>
        ),
      }
    },
  }
}

function CommentBox({
  lines,
  where = REVIEW_WORDS.on(lines),
  text,
  editing,
  back,
  still,
  id = '',
  caret,
  onText,
  onSave,
  onCancel,
}: {
  lines: Quoted[]
  /** Where it is, by its buttons; its lines by default. */
  where?: string
  text: string
  editing?: boolean
  /** The line whose number has the focus back once the box goes. */
  back?: number | undefined
  /** It was open before and comes back: it doesn't take the focus. */
  still?: boolean | undefined
  /** The box, and where its caret is kept while it moves to another line of the diff. */
  id?: string
  caret?: RefObject<Caret | null>
  onText: (text: string) => void
  onSave: (text: string) => void
  onCancel: () => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const box = field.current
    const moved = caret?.current?.id === id ? caret.current : null
    if (!box || (moved ? moved.at === null : still)) return
    box.focus({ preventScroll: !!moved })
    const [start, end] = moved?.at ?? [box.value.length, box.value.length]
    box.setSelectionRange(start, end)
  }, [])
  // Lines came in or went above it: it is drawn anew under its line, and typing goes on.
  useLayoutEffect(
    () => () => {
      const box = field.current
      if (!box || !caret) return
      const taken = caret.current?.id === id && caret.current.take
      const focused = taken || document.activeElement === box
      caret.current = { id, at: focused ? [box.selectionStart, box.selectionEnd] : null }
    },
    [],
  )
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
  if (!chat || n === 0) return <Gliding of="" />

  const send = () => {
    if (!info) return
    sendMessage(
      chat,
      [{ text: reviewMessage(review, pathsFrom(root, folder)) }],
      withTier(info.setup),
    )
    clearReview(chat)
  }

  return (
    <Gliding of="bar">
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
    </Gliding>
  )
}
