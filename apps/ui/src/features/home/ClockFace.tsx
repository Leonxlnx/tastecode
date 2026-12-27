/** The time on a counter's wheels, the day over it. */
import { useRef, useState, type CSSProperties } from 'react'
import { CLOCK, WORDS } from '../../locale'
import { Wheel } from '../wheels/Wheel'
import { useWidthGlide } from './glide'
import { useMinute } from './minute'

const DAY = new Intl.DateTimeFormat(WORDS, { weekday: 'long', month: 'long', day: 'numeric' })
/** As the computer has it, where the person chose nothing. */
export const HOURS_24 = !/[ap]m/i.test(
  new Intl.DateTimeFormat(WORDS, CLOCK).format(new Date(2026, 0, 1, 15)),
)

export function timeOf(now: Date, hours24: boolean) {
  const hours = hours24 ? now.getHours() : now.getHours() % 12 || 12
  return { hours, minutes: now.getMinutes() }
}

const wideWith = (box: HTMLElement, says: string) => {
  const { says: now = '' } = box.dataset
  box.dataset['says'] = says
  const width = parseFloat(getComputedStyle(box).width)
  box.dataset['says'] = now
  return width
}
const TURN: KeyframeAnimationOptions = { duration: 420, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' }

/** A digit has the room it needs, so 11:11 stands as close as 08:08. */
function Place({
  at,
  digit,
  held,
  up,
  gone = false,
  noNought = false,
}: {
  at: number
  digit: number
  held: boolean
  up: boolean
  gone?: boolean
  noNought?: boolean
}) {
  const box = useRef<HTMLSpanElement>(null)
  const says = gone ? '' : String(digit)
  useWidthGlide(box, says, wideWith, () => TURN)
  return (
    <span
      ref={box}
      className="f-clock__place"
      data-says={says}
      style={{ '--at': at, '--past': at > 1 ? 1 : 0 } as CSSProperties}
    >
      <Wheel digit={held ? (digit + 7) % 10 : digit} up={up} gone={gone} noNought={noNought} />
    </span>
  )
}

export function ClockFace({
  held,
  day,
  hours24,
}: {
  /** Not to be seen yet: its wheels stand a little before the time, and roll to it. */
  held: boolean
  day: boolean
  hours24: boolean
}) {
  const now = useMinute()
  const { hours, minutes } = timeOf(now, hours24)
  // Time goes up; from three in the afternoon on to 3 it goes down.
  const [was, setWas] = useState({ now, hours24, up: true })
  if (was.now !== now) setWas({ now, hours24, up: true })
  else if (was.hours24 !== hours24) setWas({ now, hours24, up: hours24 })
  const { up } = was
  const short = !hours24 && hours < 10
  return (
    <span className="f-clock">
      <span className="f-clock__day" data-off={!day || undefined}>
        {DAY.format(now)}
      </span>
      <span className="f-clock__time">
        <Place
          at={0}
          digit={Math.floor(hours / 10)}
          held={held}
          up={up}
          gone={short}
          noNought={!hours24}
        />
        <Place at={1} digit={hours % 10} held={held} up={up} />
        <span className="f-clock__colon">:</span>
        <Place at={2} digit={Math.floor(minutes / 10)} held={held} up />
        <Place at={3} digit={minutes % 10} held={held} up />
      </span>
    </span>
  )
}
