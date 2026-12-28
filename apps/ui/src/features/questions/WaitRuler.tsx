/**
 * The time a question may stand unanswered, set on a ruler that runs under a fixed needle: drag
 * it, throw it, scroll over it, press a mark, or use the arrow keys. Or type the minutes: a digit
 * starts it, as does a press on the number, and the ruler follows. The marks rise as they near the
 * needle; those behind it are the time that passes, so they stand brighter. Past an hour is the
 * end of the ruler: no limit.
 *
 * The ruler is moved by hand (refs, one frame loop that stops at rest): React only hears of the
 * time under the needle.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import '../../styles/features/questions.css'
import { reducedMotion } from '../../pages/motion'
import { MinuteWheels } from './MinuteWheels'
import { MEANS, minutesIn, MOST, placeOf, waitSaid, WAITS, type Wait } from './wait'

/** Between two marks. */
const GAP = 15
const LAST = WAITS.length - 1
const LOW = 6
const HIGH = 15
/** How many marks to each side of the needle rise with it. */
const REACH = 2.6
const STIFFNESS = 420
const DAMPING = 33
/** How far a throw carries on: its speed for this long. */
const THROW_S = 0.14
const WHEEL_REST_MS = 110
/** A first digit may be half of a number: the ruler sets off for it once no second one comes. */
const SECOND_DIGIT_MS = 280

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const round = (value: number) => Math.round(value * 100) / 100
/** Past its ends the ruler gives a little, less the further it is pulled. */
const pulled = (at: number) =>
  at < 0
    ? -0.9 * (1 - 1 / (1 - at * 0.6))
    : at > LAST
      ? LAST + 0.9 * (1 - 1 / (1 + (at - LAST) * 0.6))
      : at

export function WaitRuler({
  wait,
  onChange,
  onSettle,
  onLeave,
}: {
  wait: Wait
  /** The time under the needle, as it moves. */
  onChange: (wait: Wait) => void
  /** The time it came to rest on, or was let go for. */
  onSettle: (wait: Wait) => void
  /** Up, down, Escape and Tab: the keys go back to the menu. */
  onLeave: (e: KeyboardEvent<HTMLElement>) => void
}) {
  const rule = useRef<HTMLDivElement>(null)
  const needle = useRef<HTMLSpanElement>(null)
  const marks = useRef<(HTMLSpanElement | null)[]>([])
  /** Where the ruler stands and where it is going, in marks, and the time it goes there for. */
  const at = useRef(placeOf(wait))
  const target = useRef(at.current)
  const aim = useRef(wait)
  const speed = useRef(0)
  const frame = useRef(0)
  /** The time under the needle, as last told. */
  const under = useRef(wait)
  /** The mark it last clicked over. */
  const clicked = useRef(Math.round(at.current))
  /** On its way to a time that is told already: what it passes is not. */
  const quiet = useRef(false)
  const drag = useRef<{ x: number; from: number; moved: boolean; t: number; last: number } | null>(
    null,
  )
  const wheel = useRef(0)
  const tell = useRef({ onChange, onSettle })
  useEffect(() => {
    tell.current = { onChange, onSettle }
  })

  /** What is typed so far; null: nobody types. */
  const [draft, setDraft] = useState<string | null>(null)
  const typing = useRef<{ text: string; before: Wait; timer: number } | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const number = useRef<HTMLSpanElement>(null)
  /** A typed number is put there, not rolled to: a new pair of wheels each time. */
  const [cut, setCut] = useState({ nth: 0, fresh: false })

  const say = (now: Wait) => {
    if (now === under.current) return
    under.current = now
    tell.current.onChange(now)
  }

  const draw = () => {
    const now = at.current
    marks.current.forEach((mark, i) => {
      if (!mark) return
      const off = i - now
      const near = Math.max(0, 1 - Math.abs(off) / REACH)
      const rise = near * near * (3 - 2 * near)
      mark.style.transform = `translateX(${round(off * GAP)}px)`
      mark.style.setProperty('--tall', `${round(LOW + (HIGH - LOW) * rise)}px`)
      mark.style.opacity = String(round(0.3 + 0.5 * clamp(0.5 - off, 0, 1) + 0.2 * rise))
    })
    const nearest = clamp(Math.round(now), 0, LAST)
    if (nearest !== clicked.current) {
      clicked.current = nearest
      // The needle clicks over each mark.
      if (!reducedMotion())
        needle.current?.animate([{ transform: 'scaleY(0.8)' }, { transform: 'none' }], {
          duration: 180,
          easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
        })
    }
    if (quiet.current) return
    const free = drag.current !== null || wheel.current !== 0
    say(!free && Math.abs(now - target.current) < 0.5 ? aim.current : WAITS[nearest]!)
  }

  const stand = () => {
    cancelAnimationFrame(frame.current)
    frame.current = 0
  }

  const run = () => {
    stand()
    if (reducedMotion()) {
      at.current = target.current
      speed.current = 0
      return draw()
    }
    let before = performance.now()
    const step = (now: number) => {
      // However rarely the window draws, it gets there in its time.
      const dt = Math.min(0.25, (now - before) / 1000)
      before = now
      for (let left = dt; left > 0; left -= 0.004) {
        const h = Math.min(left, 0.004)
        speed.current += (STIFFNESS * (target.current - at.current) - DAMPING * speed.current) * h
        at.current += speed.current * h
      }
      const rests = Math.abs(target.current - at.current) < 0.004 && Math.abs(speed.current) < 0.02
      if (rests) {
        at.current = target.current
        speed.current = 0
      }
      draw()
      frame.current = rests ? 0 : requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
  }

  /** Lets the ruler run to a stop, which is the answer from now on. */
  const settle = (to: number) => {
    quiet.current = false
    target.current = clamp(Math.round(to), 0, LAST)
    aim.current = WAITS[target.current]!
    tell.current.onSettle(aim.current)
    run()
  }

  /** Sends the ruler to a time that holds at once. */
  const goTo = (to: Wait) => {
    quiet.current = true
    target.current = placeOf(to)
    aim.current = to
    say(to)
    run()
  }

  /* ---------- Typed ---------- */

  /** `rolls`: a step from the number there, which the wheels turn to. */
  const type = (text: string, rolls = false) => {
    const now = typing.current
    if (!now) return
    const digits = minutesIn(text)
    if (digits === now.text) return
    if (Number(digits) > MOST) {
      if (!reducedMotion())
        number.current?.animate(
          { transform: ['none', 'translateX(-3px)', 'translateX(2px)', 'none'] },
          { duration: 200, easing: 'ease-out' },
        )
      return
    }
    if (!rolls) setCut({ nth: cut.nth + 1, fresh: digits.length > now.text.length })
    now.text = digits
    setDraft(digits)
    clearTimeout(now.timer)
    if (!digits) return goTo(now.before)
    const minutes = Number(digits)
    if (minutes * 10 > MOST) goTo(minutes)
    else now.timer = window.setTimeout(() => goTo(minutes), SECOND_DIGIT_MS)
  }

  const startTyping = (first = '') => {
    if (typing.current) return
    // A ruler still on its way is where it was going.
    typing.current = { text: '', before: aim.current, timer: 0 }
    drag.current = null
    setDraft('')
    if (first) type(first)
    else goTo(aim.current)
  }

  /** `keep`: what was typed holds; else the time from before does. The keys go back to the ruler,
      unless they went elsewhere already (`left`). */
  const endTyping = (keep: boolean, left = false) => {
    const now = typing.current
    if (!now) return
    clearTimeout(now.timer)
    typing.current = null
    setDraft(null)
    const to = keep && now.text ? Number(now.text) : now.before
    goTo(to)
    if (to !== now.before) tell.current.onSettle(to)
    if (!left) rule.current?.focus({ preventScroll: true })
  }

  const isTyping = draft !== null
  useLayoutEffect(() => {
    if (isTyping) field.current?.focus({ preventScroll: true })
  }, [isTyping])

  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    // The menu's own keys (a digit picks a mode) stay out of it; the app's, with ⌘ or Ctrl, don't.
    if (!e.metaKey && !e.ctrlKey) e.stopPropagation()
    const by = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
    if (by)
      type(String(clamp((Number(draft) || (typing.current?.before ?? MOST)) + by, 1, MOST)), true)
    else if (e.key === 'Enter' || e.key === 'Tab') endTyping(true)
    else if (e.key === 'Escape') endTyping(false)
    else return
    e.preventDefault()
  }

  useLayoutEffect(() => {
    draw()
    return () => cancelAnimationFrame(frame.current)
  }, [])
  // Set somewhere else (another window, another chat in this box): it goes there.
  useEffect(() => {
    if (drag.current || wheel.current || typing.current || frame.current) return
    if (wait !== under.current) goTo(wait)
  }, [wait])

  useEffect(() => {
    const box = rule.current
    if (!box) return
    // React hears the wheel passively, and the menu must not scroll under the ruler.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      endTyping(true)
      stand()
      quiet.current = false
      speed.current = 0
      at.current = clamp(at.current + (by * (e.deltaMode === 1 ? 16 : 1)) / GAP / 2.4, 0, LAST)
      draw()
      clearTimeout(wheel.current)
      wheel.current = window.setTimeout(() => {
        wheel.current = 0
        settle(at.current)
      }, WHEEL_REST_MS)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      box.removeEventListener('wheel', onWheel)
      // The menu closed on the last turn of the wheel, in mid drag or before Enter: that counts.
      const { text, timer } = typing.current ?? { text: '', timer: 0 }
      const moved = wheel.current !== 0 || drag.current?.moved === true
      clearTimeout(timer)
      clearTimeout(wheel.current)
      wheel.current = 0
      drag.current = null
      typing.current = null
      if (text) tell.current.onSettle(Number(text))
      else if (moved) tell.current.onSettle(under.current)
    }
  }, [])

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    endTyping(true)
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    stand()
    drag.current = { x: e.clientX, from: at.current, moved: false, t: e.timeStamp, last: e.clientX }
    speed.current = 0
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const held = drag.current
    if (!held) return
    if (!held.moved && Math.abs(e.clientX - held.x) < 3) return
    held.moved = true
    quiet.current = false
    const dt = (e.timeStamp - held.t) / 1000
    if (dt > 0) {
      const v = -(e.clientX - held.last) / GAP / dt
      speed.current += (v - speed.current) * Math.min(1, dt / 0.04)
      held.t = e.timeStamp
      held.last = e.clientX
    }
    at.current = pulled(held.from - (e.clientX - held.x) / GAP)
    draw()
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const held = drag.current
    if (!held) return
    drag.current = null
    if (!held.moved) {
      // A press on a mark brings it under the needle.
      const box = e.currentTarget.getBoundingClientRect()
      const by = (e.clientX - box.left - box.width / 2) / GAP
      return Math.abs(by) < 0.5 ? run() : settle(at.current + by)
    }
    // Held still before it was let go: no throw.
    if (e.timeStamp - held.t > 60) speed.current = 0
    settle(at.current + speed.current * THROW_S)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey
    if (plain && (/^\d$/.test(e.key) || e.key === 'Backspace')) {
      e.preventDefault()
      e.stopPropagation()
      return startTyping(minutesIn(e.key))
    }
    const to: Record<string, number> = {
      ArrowLeft: Math.ceil(target.current) - 1,
      ArrowRight: Math.floor(target.current) + 1,
      PageDown: target.current - 5,
      PageUp: target.current + 5,
      Home: 0,
      End: LAST,
    }
    const next = to[e.key]
    if (next === undefined) return onLeave(e)
    e.preventDefault()
    e.stopPropagation()
    if (clamp(next, 0, LAST) !== target.current) settle(next)
  }

  return (
    <div className="f-wait" data-none={(wait === null && !draft) || undefined}>
      {/* The number stands over the needle, whatever its width; its unit hangs beside it. */}
      <div className="f-wait__value" data-typing={isTyping || undefined}>
        <span ref={number} className="f-wait__number">
          <MinuteWheels
            key={cut.nth}
            wait={draft ? Number(draft) : wait}
            ghost={isTyping && !draft}
            fresh={cut.fresh}
          />
          {/* As tall as the digits, which the browser's own is not; each key starts its blink over. */}
          {isTyping && (
            <span
              key={draft}
              className="f-wait__caret"
              data-empty={!draft || undefined}
              aria-hidden
            />
          )}
          <span className="f-wait__unit" aria-hidden>
            min
          </span>
        </span>
        {/* It takes the keys; the wheels show what is in it. */}
        {isTyping && (
          <input
            ref={field}
            className="f-wait__field"
            value={draft}
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            aria-label={`Minutes a question waits for you, 1 to ${MOST}`}
            onChange={(e) => type(e.target.value)}
            onKeyDown={onFieldKey}
            onBlur={() => endTyping(true, true)}
            // Two digits at most: the caret has no business between them.
            onSelect={(e) => {
              const { selectionStart, selectionEnd, value } = e.currentTarget
              if (selectionStart === selectionEnd && selectionEnd !== value.length)
                e.currentTarget.setSelectionRange(value.length, value.length)
            }}
          />
        )}
        {!isTyping && (
          <button
            type="button"
            className="f-wait__type"
            tabIndex={-1}
            aria-label="Type the minutes"
            onClick={() => startTyping()}
          />
        )}
      </div>
      <div
        ref={rule}
        className="f-wait__rule"
        role="slider"
        tabIndex={0}
        aria-label="How long a question waits for you"
        aria-valuemin={0}
        aria-valuemax={LAST}
        aria-valuenow={round(placeOf(wait))}
        aria-valuetext={waitSaid(wait)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        {WAITS.map((one, i) => (
          <span
            key={one ?? 'none'}
            ref={(mark) => {
              marks.current[i] = mark
            }}
            className="f-wait__mark"
            data-none={one === null || undefined}
          />
        ))}
        <span ref={needle} className="f-wait__needle" />
      </div>
      <p className="f-wait__means">
        <span data-on={(!isTyping && wait !== null) || undefined}>{MEANS.time}</span>
        <span data-on={(!isTyping && wait === null) || undefined}>{MEANS.none}</span>
        <span data-on={isTyping || undefined}>{MEANS.typing}</span>
      </p>
    </div>
  )
}
