/** Which one stands over the box: each in small, in the letters and the colour the person chose. */
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react'
import { RunningIcon } from '../../icons'
import { reducedMotion } from '../../pages/motion'
import { Brace } from './BracesFace'
import { HOURS_24, timeOf } from './ClockFace'
import { inksFor } from './colours'
import { DrawnFace } from './DrawnFace'
import { nameOf, type Drawing } from './drawings'
import { FACES, phrasesOf, setFace, type Face, type FaceId } from './face'

function Look({ id, face }: { id: FaceId; face: Face }) {
  if (id === 'clock') {
    const { hours, minutes } = timeOf(new Date(), face.hours24 ?? HOURS_24)
    return <span className="f-look__pic">{`${hours}:${String(minutes).padStart(2, '0')}`}</span>
  }
  if (id === 'none') return <span className="f-look__pic" data-pic="none" />
  // As much of its first phrase as a small picture has room for.
  const first = phrasesOf(face.words)[0]!
  const short = first.length > 8 ? first.split(' ')[0]!.slice(0, 8) : first
  if (id === 'dots')
    return (
      <span className="f-look__pic" data-pic="dots">
        {short}
      </span>
    )
  return (
    <span className="f-look__pic" data-pic="braces">
      <Brace />
      <span>{short}</span>
      <Brace right />
    </span>
  )
}

export function Looks({
  face,
  chosen,
  drawings,
}: {
  face: Face
  /** The face's id, or the drawing's. */
  chosen: string
  drawings: readonly Drawing[]
}) {
  const all = useRef<HTMLDivElement>(null)
  const newest = drawings.toReversed()
  const ids = [...FACES.map((one) => one.id), ...newest.map((one) => one.id)]
  const nth = ids.indexOf(chosen)
  const wasAt = useRef(-1)
  useEffect(() => {
    const moves = wasAt.current >= 0 && !reducedMotion()
    wasAt.current = nth
    all.current?.children[nth]?.scrollIntoView?.({
      inline: 'nearest',
      block: 'nearest',
      behavior: moves ? 'smooth' : 'instant',
    })
  }, [nth])

  const choose = (id: string) => {
    const own = FACES.find((one) => one.id === id)
    setFace(own ? { face: own.id } : { face: 'drawn', drawing: id })
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key]
    if (!by) return
    e.preventDefault()
    const to = (nth + by + ids.length) % ids.length
    choose(ids[to]!)
    ;(all.current?.children[to] as HTMLElement | undefined)?.focus()
  }
  const tile = (id: string) => ({
    type: 'button' as const,
    className: 'f-look',
    role: 'radio',
    'data-look': id,
    'aria-checked': chosen === id,
    tabIndex: chosen === id ? 0 : -1,
    onClick: () => choose(id),
  })
  const vars = {
    '--many': ids.length,
    '--nth': nth,
    '--f-face-width': `${face.width}%`,
    '--f-face-weight': face.weight,
    ...inksFor(face.colour, face.hues),
  } as CSSProperties
  return (
    <div
      className="f-looks"
      style={vars}
      onWheel={(e) => {
        if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY
      }}
    >
      <div
        ref={all}
        className="f-looks__all"
        role="radiogroup"
        aria-label="Style"
        onKeyDown={onKeyDown}
      >
        {FACES.map((one) => (
          <button key={one.id} {...tile(one.id)}>
            <Look id={one.id} face={face} />
            {one.label}
          </button>
        ))}
        {newest.map((one) => (
          <button key={one.id} {...tile(one.id)} title={one.wish}>
            <span className="f-look__pic" data-pic="drawn" data-state={one.state}>
              {one.svg && <DrawnFace svg={one.svg} still />}
              {one.state === 'drawing' && <RunningIcon kind="chase" />}
              {one.state === 'failed' && !one.svg && '?'}
            </span>
            <span className="f-look__name">{nameOf(one.wish)}</span>
          </button>
        ))}
        <span className="f-looks__at" aria-hidden />
      </div>
    </div>
  )
}
