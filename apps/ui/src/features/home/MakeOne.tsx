/**
 * Where an agent is asked to draw what stands over the box, and to change what it drew: the box
 * itself, with "I want" in it already, and pictures to go by.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useAgents } from '../../agents'
import { PlusIcon, RunningIcon } from '../../icons'
import { useLinger } from '../../linger'
import { reducedMotion } from '../../pages/motion'
import { CloseIcon } from '../../pages/NavIcons'
import { PICTURE_TYPES } from './picture'
import { IDEAS } from './drawing'
import type { Drawing } from './drawings'
import {
  draw,
  mayAsk,
  picturesOf,
  redraw,
  removeDrawing,
  stopDrawing,
  takeBack,
  tryAgain,
  wishOf,
} from './make'
import { MOST_PICTURES, pictureFrom, whyNot, type Picture } from './pictures'
import { seesPictures, useWhoIsAsked, type Who } from './who'
import { WhoAsks } from './WhoAsks'

export interface Asked {
  text: string
  pictures: readonly Picture[]
}
export const NOTHING: Asked = { text: '', pictures: [] }

const SHAKE = [0, -4, 3, -2, 0].map((x) => ({ translate: `${x}px 0` }))
export const shake = (el: Element | null | undefined) => {
  if (!reducedMotion()) el?.animate?.(SHAKE, { duration: 260, easing: 'ease-out' })
}

const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
const picturesAmong = (files: Iterable<File>) =>
  [...files].filter((one) => one.type.startsWith('image/'))

/** "I want ..." is there already; the rest is the person's. */
function Wish({
  id,
  label,
  hint,
  asked,
  onAsked,
  onSend,
  children,
}: {
  /** What sends it stands outside: the editor's round button. */
  id: string
  label: string
  hint: string
  asked: Asked
  onAsked: (change: (asked: Asked) => Asked) => void
  onSend: (wish: string, pictures: readonly Picture[]) => void
  children?: ReactNode
}) {
  const form = useRef<HTMLFormElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState('')
  const [over, setOver] = useState(false)
  const who = useWhoIsAsked()
  const { complete } = useAgents()
  const sees = seesPictures(who)
  const pictures = useLinger(asked.pictures, (one) => one.id, 200)

  const add = async (files: readonly File[]) => {
    if (!files.length) return
    if (!sees) return setNote(`${who!.name} can’t look at pictures.`)
    const room = MOST_PICTURES - asked.pictures.length
    if (files.length > room) setNote(`Up to ${MOST_PICTURES} pictures.`)
    else setNote('')
    for (const file of files.slice(0, room))
      try {
        const picture = await pictureFrom(file)
        onAsked((now) =>
          now.pictures.length < MOST_PICTURES
            ? { ...now, pictures: [...now.pictures, picture] }
            : now,
        )
      } catch (error) {
        setNote(whyNot(error))
      }
    field.current?.focus({ preventScroll: true })
  }
  // The chat box behind takes whatever is dropped on its page, so it is taken before it gets there.
  const take = useRef(add)
  useEffect(() => {
    take.current = add
  })
  useEffect(() => {
    const page = form.current?.closest<HTMLElement>('.yl-page')
    if (!page) return
    const onOver = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer!.dropEffect = 'copy'
      setOver(true)
    }
    const onLeave = (e: DragEvent) => {
      if (!page.contains(e.relatedTarget as Node | null)) setOver(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      setOver(false)
      void take.current(picturesAmong(e.dataTransfer!.files))
    }
    page.addEventListener('dragover', onOver, true)
    page.addEventListener('dragleave', onLeave, true)
    page.addEventListener('drop', onDrop, true)
    return () => {
      page.removeEventListener('dragover', onOver, true)
      page.removeEventListener('dragleave', onLeave, true)
      page.removeEventListener('drop', onDrop, true)
    }
  }, [])

  const send = () => {
    const wish = wishOf(asked.text)
    if (!wish) return
    if (!who && complete) return setNote('Choose a model first.')
    if (mayAsk(wish)) return onSend(wish, sees ? asked.pictures : [])
    setNote('Not with that word. Say it another way.')
    shake(form.current?.querySelector('.f-wish__words'))
    field.current?.focus({ preventScroll: true })
  }
  // Added while another one was chosen.
  const blind = !sees && asked.pictures.length > 0
  const said = note || (blind ? `${who!.name} can’t look at pictures. It goes by your words.` : '')
  return (
    <form
      ref={form}
      id={id}
      className="f-wish"
      data-over={over || undefined}
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
      onMouseDown={(e) => {
        if ((e.target as Element).closest('button, input, textarea')) return
        e.preventDefault()
        field.current?.focus()
      }}
    >
      <div className="f-wish__words">
        <div className="f-wish__field">
          <span className="f-wish__lead">I want</span>
          <textarea
            ref={field}
            rows={1}
            value={asked.text}
            placeholder={hint}
            maxLength={400}
            aria-label={label}
            onChange={(e) => {
              const text = e.target.value
              setNote('')
              onAsked((now) => ({ ...now, text }))
            }}
            onPaste={(e) => {
              const files = picturesAmong(e.clipboardData.files)
              // Beside words, a picture is only how a program copies them.
              if (!files.length || e.clipboardData.getData('text/plain').trim()) return
              e.preventDefault()
              void add(files)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              send()
            }}
          />
        </div>
      </div>
      <div className="f-wish__row">
        {sees && (
          <>
            <button
              type="button"
              className="f-wish__add"
              aria-label="Add a picture to go by"
              title="Add a picture to go by"
              disabled={asked.pictures.length >= MOST_PICTURES}
              onClick={() => picker.current?.click()}
            >
              <PlusIcon />
            </button>
            <input
              ref={picker}
              type="file"
              accept={PICTURE_TYPES.join(',')}
              multiple
              hidden
              onChange={(e) => {
                void add([...(e.target.files ?? [])])
                e.target.value = ''
              }}
            />
          </>
        )}
        {pictures.map(({ key, item, gone }) => (
          <span
            key={key}
            className="f-shot"
            data-gone={gone || undefined}
            data-off={!sees || undefined}
            inert={gone}
          >
            <img src={item.url} alt="A picture to go by" draggable={false} />
            <button
              type="button"
              aria-label="Remove this picture"
              onClick={() =>
                onAsked((now) => ({
                  ...now,
                  pictures: now.pictures.filter((one) => one !== item),
                }))
              }
            >
              <CloseIcon size={10} />
            </button>
          </span>
        ))}
        {over ? (
          <p key="over" className="f-wish__note">
            Drop it to go by it
          </p>
        ) : said ? (
          <p key={said} className="f-wish__note" role="status">
            {said}
          </p>
        ) : (
          children
        )}
        <WhoAsks onPicked={() => field.current?.focus({ preventScroll: true })} />
      </div>
    </form>
  )
}

export const MAKE_FORM = 'f-make'
export const CHANGE_FORM = 'f-change'

export function MakeOne({
  asked,
  onAsked,
  onSent,
}: {
  asked: Asked
  onAsked: (change: (asked: Asked) => Asked) => void
  onSent: () => void
}) {
  const ideas = useRef<HTMLDivElement>(null)
  return (
    <Wish
      id={MAKE_FORM}
      label="What your agent should draw: I want"
      hint="a sleeping pixel cat"
      asked={asked}
      onAsked={onAsked}
      onSend={(wish, pictures) => {
        draw(wish, pictures)
        onAsked(() => NOTHING)
        onSent()
      }}
    >
      {!asked.text && (
        <div ref={ideas} className="f-wish__ideas" role="group" aria-label="Ideas">
          {IDEAS.map((idea, nth) => (
            <button
              key={idea}
              type="button"
              className="f-idea"
              style={{ '--i': nth } as CSSProperties}
              onClick={() => {
                onAsked((now) => ({ ...now, text: idea }))
                ideas.current?.closest('form')?.querySelector('textarea')?.focus()
              }}
            >
              {idea}
            </button>
          ))}
        </div>
      )}
    </Wish>
  )
}

/** What is done and who does it: a long wish gives way, who does it never does. */
function Doing({ what, wish, by }: { what: string; wish: string; by: Who | undefined }) {
  return (
    <>
      <span>
        {what} <b>{wish}</b>
      </span>{' '}
      {by && <span className="f-drawing__by">with {by.name}</span>}
    </>
  )
}

/** How far a drawing is, or what is to be another way about it. */
export function DrawnOne({
  one,
  asked,
  onAsked,
  onStopped,
}: {
  one: Drawing
  asked: Asked
  onAsked: (change: (asked: Asked) => Asked) => void
  /** Nothing was there of it yet: with what was asked for, to ask for it another way. */
  onStopped: (asked: Asked) => void
}) {
  const again = useRef<HTMLButtonElement>(null)
  const remove = (
    <button type="button" className="f-act" onClick={() => removeDrawing(one)}>
      Delete
    </button>
  )
  if (one.state === 'drawing')
    return (
      <div className="f-drawing" role="status">
        <p className="f-drawing__says">
          <RunningIcon kind="chase" />
          <Doing
            what={one.change ? 'Changing it:' : 'Drawing'}
            wish={one.change ?? one.wish}
            by={one.by}
          />
        </p>
        <p className="f-drawing__more">
          {one.change
            ? 'The old one stays until the new one is done.'
            : 'It shows up by itself. You can keep working.'}
        </p>
        <div className="f-drawing__acts">
          <button
            type="button"
            className="f-act"
            onClick={() => {
              const pictures = picturesOf(one)
              stopDrawing(one)
              if (one.svg) onAsked(() => ({ text: one.change ?? '', pictures }))
              else onStopped({ text: one.wish, pictures })
            }}
          >
            Stop
          </button>
        </div>
      </div>
    )
  if (one.state === 'failed') {
    // They are only there for as long as the window is open.
    const lost = !!one.pictures && !picturesOf(one).length
    return (
      <div className="f-drawing" role="alert">
        <p className="f-drawing__says">
          <span>
            That didn’t work: <b>{one.change ?? one.wish}</b>
          </span>
        </p>
        <p className="f-drawing__more">
          {one.problem}
          {lost && ' Its pictures are gone, so it would go by your words.'}
        </p>
        <div className="f-drawing__acts">
          <button
            ref={again}
            type="button"
            className="f-act"
            data-main=""
            onClick={() => tryAgain(one)}
          >
            Try again
          </button>
          {remove}
          <WhoAsks onPicked={() => again.current?.focus({ preventScroll: true })} />
        </div>
      </div>
    )
  }
  return (
    <Wish
      id={CHANGE_FORM}
      label="What to change about it: I want"
      hint="it bigger, with a hat"
      asked={asked}
      onAsked={onAsked}
      onSend={(wish, pictures) => {
        redraw(one, wish, pictures)
        onAsked(() => NOTHING)
      }}
    >
      <div className="f-wish__acts">
        {one.was && (
          <button type="button" className="f-act" onClick={() => takeBack(one)}>
            Undo change
          </button>
        )}
        {remove}
      </div>
    </Wish>
  )
}
