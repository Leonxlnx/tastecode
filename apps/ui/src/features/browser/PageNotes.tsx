/**
 * Notes on the page, the Browser's mode for telling an agent about what's on it: moving over the
 * page outlines the element under the pointer, a click pins it and opens a small note field, and
 * Enter adds the note; several can be taken. When the mode ends (Add to chat, Escape, the
 * toolbar's button again, or the page going to another address), the notes go into the chat
 * box of the chat the Browser belongs to, each as its picture, its words and its data
 * (notes.ts), and the user sends as usual: nothing is sent by itself.
 *
 * Nothing is put into the page: the outlines are drawn here, over the <webview>, and the page
 * is only read (notes.ts, probeScript) and captured by the desktop shell. While the mode is on
 * the page gets no pointer events; the wheel still scrolls it. The classic client's annotation
 * mode (apps/web BrowserAnnotations.tsx) is where the reading loop, the timeouts for a hung page
 * and the field's place come from.
 * Styles: styles/features/browser.css (.f-browser-notes).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { PencilIcon } from '../../icons'
import '../../styles/features/browser.css'
import {
  boxInPicture,
  MOST_NOTES,
  noteReady,
  notePlace,
  noteWords,
  pageText,
  PageProbe,
  probeScript,
  type NoteBox,
  type NoteTarget,
  type PageNote,
  type ProbeRequest,
} from './notes'

/** The part of Electron's <webview> the notes use. */
export type NoteView = HTMLElement & {
  executeJavaScript(code: string): Promise<unknown>
  capturePage(): Promise<{ toDataURL(): string }>
  getURL(): string
  getTitle(): string
}

const TRACKING_MS = 250
/** Long past a healthy page's answer, which takes a frame. */
export const PAGE_ANSWER_MS = 2_000
const CAPTURE_MS = 10_000
/** The widest picture of the page sent with a note: wider costs the agent, not detail. */
export const NOTE_PICTURE_WIDTH = 1600

/** A hung page never answers, and every click would wait for it. */
export function withinTime<T>(answer: Promise<T>, limit: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The page did not answer')), limit)
    void answer.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/** Reads the page hasn't answered yet: a hung page keeps them, and no more are started. */
const unanswered = new WeakMap<NoteView, number>()

/**
 * The last note's number in this window. Notes are numbered on from round to round, so two
 * rounds in one chat box never both have a Note 1 (or two files named page-note-1.txt in one
 * message, which the agent couldn't tell apart).
 */
let lastNumber = 0
/** For the tests: numbering starts at 1 again. */
export const resetNoteNumbers = () => {
  lastNumber = 0
}

async function readPage(view: NoteView, request: ProbeRequest) {
  unanswered.set(view, (unanswered.get(view) ?? 0) + 1)
  const answer = view.executeJavaScript(probeScript(request))
  void answer
    .catch(() => undefined)
    .finally(() => unanswered.set(view, (unanswered.get(view) ?? 1) - 1))
  return PageProbe.parse(await withinTime(answer, PAGE_ANSWER_MS))
}

/** The mark's colour: the window's own attention blue. */
function markColour() {
  return (
    getComputedStyle(document.documentElement).getPropertyValue('--attention').trim() || '#4c9dff'
  )
}

/**
 * The visible page as the shell captures it, drawn at most `width` wide on white (a page with no
 * background of its own captures transparent), with `box` (in the page's CSS pixels) outlined.
 * Base64 PNG.
 */
export async function pagePicture(
  view: Pick<NoteView, 'capturePage'>,
  page: { width: number; height: number },
  box?: NoteBox,
  width = NOTE_PICTURE_WIDTH,
): Promise<string> {
  const capture = await view.capturePage()
  const image = new Image()
  image.src = capture.toDataURL()
  await image.decode()
  const scale = Math.min(1, width / Math.max(1, image.naturalWidth))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No canvas')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const at = box ? boxInPicture(box, page, canvas) : undefined
  if (at) {
    // As wide as 2 CSS pixels of the page, outside the element so its edge stays visible.
    const line = Math.max(2, Math.round((2 * canvas.width) / page.width))
    context.strokeStyle = markColour()
    context.lineWidth = line
    context.strokeRect(at.x - line / 2, at.y - line / 2, at.width + line, at.height + line)
  }
  const url = canvas.toDataURL('image/png')
  return url.slice(url.indexOf(',') + 1)
}

export type NotesState = {
  notes: PageNote[]
  /** The note being written, once it says something: it goes along when the mode ends. */
  writing?: PageNote | undefined
  /** What the bar says. */
  status: 'empty' | 'some' | 'full' | 'unreadable'
}

/** What the notes' bar says, by how the round stands (`some`: the count). */
const NOTES_SAY: Record<NotesState['status'], string> = {
  empty: 'Click an element to add a note',
  some: '',
  full: 'That’s the most notes for one round',
  unreadable: 'Can’t read this page right now',
}
const TEXT_ONLY = 'Text only: this chat’s agent doesn’t take pictures'
const countOf = (count: number) => (count === 1 ? '1 note' : `${count} notes`)

/**
 * The bar under the address while notes are taken, built as the agent's bar is (AgentBar.tsx:
 * the address field's twin, folding in and out): what to do or how many notes there are, and
 * Add to chat (Done before the first note). `said`: a moment's word once the notes went.
 */
export function NotesBar({
  on,
  round,
  images,
  said,
  onDone,
}: {
  on: boolean
  round: NotesState
  images: boolean
  said: string | null
  onDone: () => void
}) {
  const shown = on || said !== null
  const now = on
    ? round.status === 'empty' && !images
      ? `${NOTES_SAY.empty} · ${TEXT_ONLY}`
      : NOTES_SAY[round.status] ||
        (images ? countOf(round.notes.length) : `${countOf(round.notes.length)} · ${TEXT_ONLY}`)
    : (said ?? '')
  // It folds away with what it said last (as PageBar, BrowserTools.tsx).
  const [last, setLast] = useState(now)
  if (shown && now !== last) setLast(now)
  const words = shown ? now : last
  return (
    <div
      className="yl-acc f-browser-agent"
      data-notes=""
      data-open={shown || undefined}
      inert={!shown}
    >
      <div className="yl-acc__inner">
        <div className="f-browser-agent__bar" role="status">
          <span className="f-browser-agent__mark">
            <PencilIcon size={14} />
          </span>
          <span className="f-browser-agent__words">{words}</span>
          {on && (
            <button className="yl-textbtn f-browser-agent__stop" onClick={onDone}>
              {round.notes.length > 0 || round.writing ? 'Add to chat' : 'Done'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export function PageNotes({
  view,
  images,
  onNotes,
  onExit,
}: {
  view: NoteView
  /** The chat takes pictures: a note carries the page's picture. */
  images: boolean
  /** The notes as they are now, for the bar and for when the mode ends. */
  onNotes: (state: NotesState) => void
  onExit: () => void
}) {
  const [notes, setNotes] = useState<PageNote[]>([])
  const [hover, setHover] = useState<NoteTarget>()
  const [boxes, setBoxes] = useState<ReadonlyMap<number, NoteBox | null>>(new Map())
  const [page, setPage] = useState({ width: 1, height: 1 })
  // The element a note is being written for, and the note's picture once it's taken.
  const [writing, setWriting] = useState<{
    number: number
    target: NoteTarget
    url: string
    title: string
    page: { width: number; height: number }
    words: string
    picture?: string
    taking: boolean
  }>()
  const [place, setPlace] = useState<{ left: number; top: number }>()
  const [busy, setBusy] = useState(false)
  const [unreadable, setUnreadable] = useState(false)

  const overlay = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLFormElement>(null)
  const pointer = useRef<{ x: number; y: number } | undefined>(undefined)
  const pendingScroll = useRef({ dx: 0, dy: 0 })
  const requestRead = useRef<() => void>(() => undefined)
  const writingRef = useRef(writing)
  // The elements followed: the notes', and the one a note is being written for.
  const tracked = useRef<{ number: number; selector: string }[]>([])
  const told = useRef(onNotes)
  useLayoutEffect(() => {
    writingRef.current = writing
    tracked.current = [
      ...notes.map((note) => ({ number: note.number, selector: note.target.selector })),
      ...(writing ? [{ number: writing.number, selector: writing.target.selector }] : []),
    ]
    told.current = onNotes
  })
  const draft = useMemo<PageNote | undefined>(
    () =>
      writing && noteReady(writing.words)
        ? {
            number: writing.number,
            words: noteWords(writing.words),
            target: writing.target,
            url: writing.url,
            title: writing.title,
            page: writing.page,
            ...(writing.picture ? { picture: writing.picture } : {}),
          }
        : undefined,
    [writing],
  )
  useEffect(() => {
    told.current({
      notes,
      writing: draft,
      status: unreadable
        ? 'unreadable'
        : notes.length >= MOST_NOTES
          ? 'full'
          : notes.length === 0
            ? 'empty'
            : 'some',
    })
  }, [notes, draft, unreadable])

  useEffect(() => {
    let stopped = false
    let reading = false
    let readAgain = false
    let frame: number | undefined
    const read = async () => {
      if (reading) {
        readAgain = true
        return
      }
      // A read the page never answered still runs in it; the next one waits until it ends.
      if ((unanswered.get(view) ?? 0) > 0) return
      reading = true
      const scroll = pendingScroll.current
      pendingScroll.current = { dx: 0, dy: 0 }
      const pins = tracked.current
      const at = writingRef.current ? undefined : pointer.current
      const request: ProbeRequest = {
        selectors: pins.map((pin) => pin.selector),
        ...(at ? { point: at } : {}),
        ...(scroll.dx || scroll.dy ? { scroll } : {}),
      }
      try {
        const data = await readPage(view, request)
        if (stopped) return
        setPage({ width: data.width, height: data.height })
        setBoxes(new Map(pins.map((pin, index) => [pin.number, data.targets[index]?.box ?? null])))
        setHover(data.hit ?? undefined)
        setUnreadable(false)
      } catch {
        // Expected for a moment while a page loads; the next read clears it.
        if (!stopped) setUnreadable(true)
      } finally {
        reading = false
        if (readAgain && !stopped) {
          readAgain = false
          void read()
        }
      }
    }
    requestRead.current = () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        void read()
      })
    }
    void read()
    // Pages move on their own too: layout shifts, carousels, late images.
    const timer = window.setInterval(() => {
      if (tracked.current.length > 0) void read()
    }, TRACKING_MS)
    overlay.current?.focus({ preventScroll: true })
    return () => {
      stopped = true
      window.clearInterval(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
      requestRead.current = () => undefined
    }
  }, [view])

  const writingBox = writing ? (boxes.get(writing.number) ?? writing.target.box) : undefined
  useLayoutEffect(() => {
    if (!writingBox || !overlay.current || !field.current) {
      setPlace(undefined)
      return
    }
    const area = overlay.current.getBoundingClientRect()
    // Its own size, not the one it is drawn at while it opens (`yl-dd-in`).
    const size = { width: field.current.offsetWidth, height: field.current.offsetHeight }
    const scaleX = area.width / page.width
    const scaleY = area.height / page.height
    const next = notePlace(
      {
        x: writingBox.x * scaleX,
        y: writingBox.y * scaleY,
        width: writingBox.width * scaleX,
        height: writingBox.height * scaleY,
      },
      area,
      size,
    )
    setPlace((was) => (was?.left === next.left && was.top === next.top ? was : next))
  }, [writingBox, page])

  // The field measures itself hidden first, and a hidden field can't take focus.
  const placed = place !== undefined
  useEffect(() => {
    if (placed) field.current?.querySelector('textarea')?.focus()
  }, [writing?.number, placed])

  const toPoint = (x: number, y: number) => {
    const rect = overlay.current!.getBoundingClientRect()
    return { x: (x - rect.x) / rect.width, y: (y - rect.y) / rect.height }
  }
  const boxStyle = (box: NoteBox): CSSProperties => ({
    left: `${(box.x / page.width) * 100}%`,
    top: `${(box.y / page.height) * 100}%`,
    width: `${(box.width / page.width) * 100}%`,
    height: `${(box.height / page.height) * 100}%`,
  })
  const onPage = (box: NoteBox | null | undefined): box is NoteBox =>
    !!box &&
    box.width > 0 &&
    box.height > 0 &&
    box.x + box.width > 0 &&
    box.y + box.height > 0 &&
    box.x < page.width &&
    box.y < page.height

  const closeField = () => {
    setWriting(undefined)
    overlay.current?.focus({ preventScroll: true })
  }

  const pin = async (x: number, y: number) => {
    if (busy || notes.length >= MOST_NOTES) return
    setBusy(true)
    try {
      const data = await readPage(view, { point: toPoint(x, y), withText: true })
      const hit = data.hit
      if (!hit || !hit.box.width || !hit.box.height) return
      const target: NoteTarget = {
        ...hit,
        tag: pageText(hit.tag, 64),
        text: pageText(hit.text, 500),
        selector: pageText(hit.selector, 2048),
        ...(hit.otherSite !== undefined ? { otherSite: pageText(hit.otherSite, 300) } : {}),
      }
      const number = ++lastNumber
      const shot = { width: data.width, height: data.height }
      setPage(shot)
      // The field opens at once; the picture follows (a capture is slower than a click should
      // feel), and Enter waits for it.
      setWriting({
        number,
        target,
        url: pageText(view.getURL(), 2048),
        title: pageText(view.getTitle(), 300),
        page: shot,
        words: '',
        taking: images,
      })
      if (!images) return
      const picture = await withinTime(pagePicture(view, shot, hit.box), CAPTURE_MS).catch(
        () => undefined,
      )
      setWriting((was) =>
        was?.number === number ? { ...was, taking: false, ...(picture ? { picture } : {}) } : was,
      )
    } catch {
      setUnreadable(true)
    } finally {
      setBusy(false)
    }
  }

  const add = () => {
    if (!draft || writing?.taking) return
    setNotes((was) => [...was, draft])
    closeField()
  }

  const pinned = (selector: string) => notes.some((note) => note.target.selector === selector)

  return (
    <>
      <div
        ref={overlay}
        className="f-browser-notes"
        tabIndex={-1}
        aria-label="Notes on the page"
        data-busy={busy || undefined}
        onPointerMove={(event) => {
          pointer.current = toPoint(event.clientX, event.clientY)
          requestRead.current()
        }}
        onPointerLeave={() => {
          pointer.current = undefined
          setHover(undefined)
        }}
        onClick={(event) => {
          event.stopPropagation()
          if (!writing) void pin(event.clientX, event.clientY)
          else if (noteReady(writing.words)) field.current?.querySelector('textarea')?.focus()
          else closeField()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          onExit()
        }}
        onWheel={(event) => {
          pointer.current = toPoint(event.clientX, event.clientY)
          pendingScroll.current.dx += event.deltaX
          pendingScroll.current.dy += event.deltaY
          requestRead.current()
        }}
      >
        {notes.map((note) => {
          const box = boxes.get(note.number)
          return onPage(box) ? (
            <div key={note.number} className="f-browser-notes__pinned" style={boxStyle(box)}>
              <span className="f-browser-notes__number">{note.number}</span>
            </div>
          ) : null
        })}
        {hover && !writing && !pinned(hover.selector) ? (
          <div
            className="f-browser-notes__outline"
            data-inside={hover.box.y < 22 || undefined}
            style={boxStyle(hover.box)}
          >
            <span className="f-browser-notes__tag">{pageText(hover.tag, 32)}</span>
          </div>
        ) : null}
        {writing && onPage(writingBox) ? (
          <div className="f-browser-notes__pinned" style={boxStyle(writingBox)}>
            <span className="f-browser-notes__number">{writing.number}</span>
          </div>
        ) : null}
      </div>
      {writing ? (
        <form
          ref={field}
          className="f-browser-notes__field"
          style={place ?? { visibility: 'hidden' }}
          onSubmit={(event) => {
            event.preventDefault()
            add()
          }}
        >
          <p className="f-browser-notes__about" title={writing.target.selector}>
            <code>{pageText(writing.target.tag, 32)}</code>
            {writing.target.otherSite !== undefined ? (
              <span>A frame from another site: the note is about all of it.</span>
            ) : writing.target.text ? (
              <span>{pageText(writing.target.text, 80)}</span>
            ) : null}
          </p>
          <textarea
            maxLength={2000}
            rows={2}
            placeholder="What should change?"
            aria-label={`Note ${writing.number}`}
            value={writing.words}
            onChange={(event) => setWriting({ ...writing, words: event.target.value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                event.stopPropagation()
                return
              }
              if (event.key === 'Escape') {
                event.stopPropagation()
                closeField()
              } else if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                add()
              }
            }}
          />
        </form>
      ) : null}
    </>
  )
}
