import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { reducedMotion } from '../../pages/motion'
import { onHomeEditAsk, takeHomeEdit } from './askEdit'
import { AROUND, BracesFace } from './BracesFace'
import { ClockFace, HOURS_24 } from './ClockFace'
import { DotsFace } from './DotsFace'
import { DrawnFace } from './DrawnFace'
import { ratioOf } from './drawing'
import { useDrawings, type Drawing } from './drawings'
import { inksFor } from './colours'
import { phrasesOf, useFace, type Face } from './face'
import { FaceEditor } from './FaceEditor'
import { FAMILY, widestOf } from './letters'
import { watch } from './make'
import { tidySuggesting } from './suggest'
import '../../styles/features/home.css'

/** One file has every width and weight, so any of them asks for it. */
const FACE = `500 expanded 58px ${FAMILY}`
const LETTERS = '0123456789:'
const DIGITS = [...'0123456789']

/** How long the face waits at most for its letters. They come with the app, so they do come: on a busy
    computer later than one would think, and a face in other letters looks like a fault. */
const LIMIT_MS = 3000
/** As long as it takes to arrive (home.css). */
const ARRIVE_MS = 900
/** How long a phrase stands before the next one. */
const PHRASE_MS = 9000
/** The one that goes is gone by then (home.css). */
const LEAVE_MS = 420
/** So far it is out of the way of the one that comes. */
const ROOM_MS = 130
/** As long as the box takes to its other place (home.css). */
const MOVE_MS = 460
/** Two presses closer than this are one double click. */
const TWICE_MS = 500

/** What the dots say while an agent draws, and where nothing came of it. */
const DRAWING = ['one moment', 'drawing it', 'adding color']
const DRAWING_MS = 5000
const FAILED = ['that didn’t work']

/** New chat has shown in this window: the face arrives once, later visits find it there. */
let arrived = false
/** Each visit goes on with the next phrase. */
let visits = 0

const lettersThere = () => !('fonts' in document) || document.fonts.check(FACE, LETTERS)

async function lettersCame(): Promise<boolean> {
  if (lettersThere()) return true
  try {
    return (await document.fonts.load(FACE, LETTERS)).length > 0
  } catch {
    return false
  }
}

// The page has asked for the file (vite.config.ts); a face counts as there only once somebody wants it.
void lettersCame()

/** Whoever has opened the editor once needs no hint how. */
const KNOWN = 'yolren.home.known'
const knows = () => {
  try {
    return localStorage.getItem(KNOWN) !== null
  } catch {
    return true
  }
}

/** What there is to be seen: another one of these comes in as the last goes. */
interface View {
  id: string
  kind: 'clock' | 'dots' | 'braces' | 'none' | 'drawn' | 'wait'
  face: Face
  drawing?: Drawing | undefined
}

function viewOf(face: Face, drawings: readonly Drawing[], editing: boolean): View {
  if (face.face !== 'drawn') return { id: face.face, kind: face.face, face }
  const drawing = drawings.find((one) => one.id === face.drawing)
  if (drawing?.svg) return { id: drawing.id, kind: 'drawn', face, drawing }
  // Nothing came of it: what stood there before stands there again, unless one looks after it.
  const before = drawing?.before
  if (!drawing || (drawing.state === 'failed' && !editing)) {
    if (before?.face !== 'drawn')
      return viewOf({ ...face, face: before?.face ?? 'clock' }, drawings, editing)
    const last = drawings.find((one) => one.id === before.drawing && one.svg)
    return last
      ? { id: last.id, kind: 'drawn', face, drawing: last }
      : viewOf({ ...face, face: 'clock' }, drawings, editing)
  }
  return { id: `${drawing.id} wait`, kind: 'wait', face, drawing }
}

/** One face, from its entrance until it has gone. */
function Standing({
  view,
  at,
  waiting,
  comes,
  leaving,
  plain,
  onGone,
}: {
  view: View
  at: number
  /** The page has not arrived yet. */
  waiting: boolean
  /** It takes another's place, in a movement of its own. */
  comes: boolean
  leaving: boolean
  plain: boolean
  onGone: () => void
}) {
  const { kind, face, drawing } = view
  // Unseen until the one before it makes room: from there it comes in.
  const [ready, setReady] = useState(!comes)
  useEffect(() => {
    if (ready) return
    const timer = setTimeout(() => setReady(true), reducedMotion() ? 0 : ROOM_MS)
    return () => clearTimeout(timer)
  }, [ready])
  const gone = useRef(onGone)
  useEffect(() => {
    gone.current = onGone
  })
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => gone.current(), reducedMotion() ? 0 : LEAVE_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  const held = waiting || !ready || leaving

  const { width, weight, words } = face
  const phrases = useMemo(
    () => (kind === 'wait' ? (drawing?.state === 'failed' ? FAILED : DRAWING) : phrasesOf(words)),
    [kind, drawing?.state, words],
  )
  const letters = { width, weight, family: plain ? 'sans-serif' : FAMILY }
  const widest = useMemo(() => {
    // Read again once its letters are there.
    void waiting
    const own = { width, weight, family: plain ? 'sans-serif' : FAMILY }
    if (kind === 'clock') return widestOf(DIGITS, own) * 4 + 0.4
    return widestOf(phrases, own)
  }, [kind, phrases, width, weight, plain, waiting])
  const wide =
    kind === 'drawn'
      ? ratioOf(drawing!.svg)
      : kind === 'braces'
        ? widest + AROUND
        : widest + (kind === 'clock' ? 0 : 0.2)

  const vars = {
    '--f-face-size': face.size / 100,
    '--f-face-wide': Math.round(wide * 1000) / 1000,
    '--f-face-width': `${width}%`,
    '--f-face-weight': weight,
    '--f-face-fade': face.fade ? 1 : 0,
  } as CSSProperties
  return (
    <span
      className="f-face"
      data-face={kind === 'wait' ? 'dots' : kind}
      data-day={(kind === 'clock' && face.day) || undefined}
      data-comes={comes || undefined}
      data-held={held || undefined}
      data-leaving={leaving || undefined}
      style={vars}
    >
      {kind === 'clock' && (
        <ClockFace held={held && !leaving} day={face.day} hours24={face.hours24 ?? HOURS_24} />
      )}
      {kind === 'braces' && <BracesFace phrases={phrases} at={at} />}
      {(kind === 'dots' || kind === 'wait') && (
        <DotsFace
          held={held}
          text={phrases[at % phrases.length]!}
          letters={letters}
          widest={widest}
          busy={kind === 'wait' && drawing?.state === 'drawing'}
        />
      )}
      {kind === 'drawn' && <DrawnFace svg={drawing!.svg} />}
    </span>
  )
}

/**
 * What stands above the chat box on New chat: the face the person set (face.ts), or what an agent
 * drew for it (drawings.ts). Its place (it and the box stand together in the middle of the page),
 * and when it steps aside (the first-run sheet is up, or the page is too low for it) are CSS's
 * (styles/features/home.css). A double click on it, or on the free page above the box, edits it:
 * the box makes room for the editor, and what is changed there shows here at once.
 *
 * The first time in a window it waits until its letters are there. Letters that are not there by the
 * limit are not waited for: the face is then set in the interface's font and stays in it until the
 * page is opened again, so nothing changes under the eye.
 */
export function HomeFace() {
  const [phase, setPhase] = useState<'wait' | 'arrive' | 'there'>(() =>
    arrived || (reducedMotion() && lettersThere()) ? 'there' : 'wait',
  )
  const [plain, setPlain] = useState(() => arrived && !lettersThere())
  const waiting = phase === 'wait'

  useEffect(() => {
    if (!waiting) {
      arrived = true
      return
    }
    let here = true
    let own = false
    const start = () => {
      if (!here) return
      here = false
      setPlain(!own)
      setPhase(reducedMotion() ? 'there' : 'arrive')
    }
    const limit = setTimeout(start, LIMIT_MS)
    void lettersCame().then((came) => {
      own = came
      start()
    })
    return () => {
      here = false
      clearTimeout(limit)
    }
  }, [waiting])
  useEffect(() => {
    if (phase !== 'arrive') return
    const timer = setTimeout(() => setPhase('there'), ARRIVE_MS)
    return () => clearTimeout(timer)
  }, [phase])
  // One may have been drawn meanwhile, or is still (make.ts).
  useEffect(() => {
    watch()
    tidySuggesting()
  }, [])

  const face = useFace()
  const drawings = useDrawings()
  const zone = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const closed = useRef(-Infinity)
  const [editing, setEditing] = useState(false)
  const [known, setKnown] = useState(knows)
  // The box goes to its other place in a movement; as the window is resized it follows at once.
  const [moves, setMoves] = useState(false)
  const edit = (on: boolean) => {
    if (on === editing) return
    if (!on) closed.current = performance.now()
    setEditing(on)
    setMoves(true)
    if (known) return
    setKnown(true)
    try {
      localStorage.setItem(KNOWN, '1')
    } catch {
      // It is told again next time.
    }
  }
  // Asked for from Settings › Appearance, before this page was up or while it is.
  const opens = useRef(edit)
  useEffect(() => {
    opens.current = edit
  })
  useEffect(() => {
    const take = () => {
      if (takeHomeEdit()) opens.current(true)
    }
    take()
    return onHomeEditAsk(take)
  }, [])
  useEffect(() => {
    if (!moves) return
    const timer = setTimeout(() => setMoves(false), MOVE_MS)
    return () => clearTimeout(timer)
  }, [moves, editing])

  const view = useMemo(() => viewOf(face, drawings, editing), [face, drawings, editing])
  const [faces, setFaces] = useState([{ key: 0, view, leaving: false }])
  const last = faces.at(-1)!
  if (last.view.id !== view.id)
    setFaces([
      ...faces.map((one) => ({ ...one, leaving: true })),
      { key: last.key + 1, view, leaving: false },
    ])
  else if (last.view !== view) setFaces([...faces.slice(0, -1), { ...last, view }])

  const [at, setAt] = useState(() => visits++)
  const { kind } = view
  const waits = kind === 'wait'
  if (last.view.id !== view.id && waits) setAt(0)
  const many = waits ? DRAWING.length : phrasesOf(face.words).length
  const talks = kind === 'dots' || kind === 'braces' || waits
  useEffect(() => {
    // Whoever writes the words sees the one being written.
    if (!talks || (editing && !waits) || waiting || many < 2) return
    const timer = setInterval(
      () => {
        const page = zone.current?.closest('.nd-body')
        // Not while someone writes under it, and not out of sight.
        if (document.hidden || !page?.hasAttribute('data-on')) return
        if (!waits && page.querySelector('.yl-chat__field')?.textContent?.trim()) return
        setAt((nth) => nth + 1)
      },
      waits ? DRAWING_MS : PHRASE_MS,
    )
    return () => clearInterval(timer)
  }, [talks, waits, editing, waiting, many])

  const standing = {
    'data-face': kind,
    'data-editing': editing || undefined,
    'data-moves': moves || undefined,
  }
  const failed =
    face.face === 'drawn' &&
    drawings.find((one) => one.id === face.drawing)?.state === 'failed' &&
    !view.drawing?.svg
  const onDoubleClick = (e: MouseEvent) => {
    // Its first press may just have closed the editor.
    if (e.button === 0 && performance.now() - closed.current > TWICE_MS) edit(!editing)
  }

  return (
    <>
      <div
        ref={zone}
        className="f-home-line"
        {...standing}
        onDoubleClick={onDoubleClick}
        // Pressed twice it is edited, not picked as text.
        onMouseDown={(e) => e.detail > 1 && e.preventDefault()}
      >
        <h1 className="f-home-line__name">New chat</h1>
        <button
          ref={button}
          type="button"
          className="f-home-line__text"
          data-wait={waiting || undefined}
          data-arrive={phase === 'arrive' || undefined}
          data-plain={plain || undefined}
          style={inksFor(face.colour, face.hues) as CSSProperties}
          aria-label="Edit what stands over the chat box"
          aria-expanded={editing}
          // From the keys; the pointer presses twice (above).
          onClick={(e) => e.detail === 0 && edit(!editing)}
        >
          {faces.map(({ key, view, leaving }) => (
            <Standing
              key={key}
              view={view}
              at={at}
              waiting={waiting}
              comes={key > 0}
              leaving={leaving}
              plain={plain}
              onGone={() => setFaces((all) => all.filter((one) => one.key !== key))}
            />
          ))}
        </button>
        {!editing && (
          <span className="f-home-line__hint" data-stays={failed || undefined} aria-hidden>
            {failed ? (
              'Your drawing didn’t work out. Double-click to see why'
            ) : (
              <>
                {!known && <span className="f-home-line__mouse">Double-click to edit</span>}
                <span className="f-home-line__keys">Enter to edit</span>
              </>
            )}
          </span>
        )}
      </div>
      <FaceEditor
        open={editing}
        anchor={button}
        standing={standing}
        onSay={setAt}
        onClose={() => edit(false)}
      />
    </>
  )
}
