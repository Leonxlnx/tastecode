import { reducedMotion } from '../pages/motion'
import { awayFrom, placeAt, placeStands, REWRAPPED, type Place } from './place'
import { AFTER_STALL_MS, STALL_MS, stalls } from './reveal-clock'

/** Sent to the end (Latest, a message sent), it eases there. */
const FOLLOW_MS = 70
/** Following an answer, it speeds up and slows down as a weight on a soft spring does (critically
    damped, never past the end): lines that arrive one after the other become one even movement.
    Eased to each line alone, the view started at full speed and crept to a stop at every line. */
const PULL = 1 / 45
// After a stall (two of its own frames, or the reveal clock's, STALL_MS apart) the follower
// jumps to the end for AFTER_STALL_MS instead of gliding (see `stalls`).
const NEAR = 48
/** For this long after the rows came back (`redrawn`), what comes in late is not glided to. */
const LATE_MS = 1000
/** The most the follower's own glide moves the view in one frame near the end (a long frame or
    a chunk of text laid out at once used to give a step of 45 px or more); a block walking to
    its height adds its own step (glide.tsx, 16 px). Further away (sent to the end: Latest, a
    message sent; text that came faster than that after a stalled window) an eighth of the way. */
const STEP = 20

/**
 * A block of the column changed its height by `detail` pixels this frame on its way to a new
 * size (glide.tsx): the follower moves the view by as much in the same frame, so what is under
 * the block (the newest line) stays where it is.
 */
export const GREW = 'yl-grew'

/**
 * A block that got shorter was measured at its new height and now walks there from the old one
 * (a question's card once it's answered). Measured, the column was shorter for a moment and the
 * browser pulled the view up by as much; the column is as tall as before again, so neither the
 * observer nor the end shows it, and the scroll event read as the reader leaving the end. The
 * follower puts the view back in the same frame.
 */
export const MEASURED = 'yl-measured'

/** Far behind the end (a chunk of text laid out at once), the follower has blocks wait with
    their walk (glide.tsx) and takes their share of the frame itself: FAR_STEP instead of
    STEP, from the frame after it asked, when no block walks any more. It gets there by degrees,
    all of it FAR_ALL px past where that starts: at once, a view a line further behind than
    usual (a code block's first line) leapt 36 px in one frame. */
export const walks = { held: false }
const FAR_STEP = 36
const FAR_FROM = 3 * STEP
const FAR_ALL = 120
/** What a walking block moves in a frame (glide.tsx). */
const WALK = 16

/** Each follower's answer to: is it still gliding to the end? (A finished turn's work folds up only
    once the view rests at the end, items.tsx Work: at rest the browser keeps the last words in
    place when the column gets shorter above them.) */
const followers = new Map<
  HTMLElement,
  {
    glides: () => boolean
    follows: () => boolean
    keep: () => void
    shifted: (from: number) => void
  }
>()
/**
 * Moves the view of `box` by as much as came or went above what is in sight, to leave the words
 * where they are (KeepPlace.tsx, window.ts, LongRows.tsx). Its follower is told: any other scroll
 * up is the reader's, whose hand it can't always see (a key pressed with the focus on the page,
 * the middle button).
 */
export function shiftView(box: HTMLElement, by: number): void {
  const from = box.scrollTop
  box.scrollTop += by
  followers.get(box)?.shifted(from)
}
/**
 * Something under the views (the chat box) was laid out smaller and is drawn at its old size again,
 * from where it glides: the browser pulled each view up by the difference meanwhile, which read as
 * the reader having scrolled away. Those that follow go back to where they were, in this frame.
 */
export const keepViews = () => followers.forEach((view) => view.keep())
/** Some view is still gliding to its end. */
export const gliding = () => [...followers.values()].some((view) => view.glides())
/** Whether the reader has scrolled up from the end of the view `el` is in, to where it is in
    sight (or above that): what gets shorter there moves what they read. */
export function readFrom(el: Element): boolean {
  for (const [box, view] of followers)
    if (box.contains(el))
      return !view.follows() && el.getBoundingClientRect().top < box.getBoundingClientRect().bottom
  return false
}
/** The same of a stretch of steps in a chat's column, by its first step: asked while it still
    stands there. */
export function readsRun(run: string): boolean {
  for (const [box] of followers) {
    const el = box.querySelector(`[data-run="${CSS.escape(run)}"]`)
    if (el) return readFrom(el)
  }
  return false
}
/** Whether the reader has something in the column `el` in hand that would be gone once it folds:
    text they marked, or a step or a stretch they opened there. Until it has left the view at
    the top. */
export function inHand(el: Element): boolean {
  for (const [box] of followers) {
    if (!box.contains(el)) continue
    const top = box.getBoundingClientRect().top
    const marked = document.getSelection()
    if (marked && !marked.isCollapsed && marked.rangeCount > 0) {
      const range = marked.getRangeAt(0)
      if (range.intersectsNode(el) && range.getBoundingClientRect().bottom > top) return true
    }
    // One in a fold (Earlier.tsx, a finished turn) stays where it is whatever leaves the column.
    return [...el.querySelectorAll('.yl-steps .yl-tl__row[aria-expanded="true"]')].some(
      (row) =>
        !row.closest('.yl-work, [inert]') &&
        row.closest('.yl-tl, .yl-steps')!.getBoundingClientRect().bottom > top,
    )
  }
  return false
}

/** The view was put somewhere else by the app itself (Latest, a step to one of your messages, a
    message sent): a glide of Find's that is still under way gives way to that (FindBar.tsx). */
export const PUT = 'yl-put'

/** For this long after the column was laid out for another width, what stood at the view's top is
    kept there while the rest settles (turns come back into the page, code is painted). */
const REWRAP_MS = 2000
/** For this long after the window or the column changed its width, a scroll nobody asked for is the
    browser's: laid out wider for a moment (the shell measures where the panel and the sidebar go),
    the column ends sooner, and the view is pulled up to that and left there. */
const MOVING_MS = 400

const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
/** How long a turn of the wheel upwards that moved nothing keeps the view from following. */
const UNMOVED_MS = 200
/** By then what `hold` was for is done: the view is where it was put, what opened there is open. */
const PUT_MS = 700

/** Whether something between `el` and `box` (a long output, a code block) scrolls up first. */
function takesUp(el: EventTarget | null, box: HTMLElement): boolean {
  for (let at = el instanceof Element ? el : null; at && at !== box; at = at.parentElement)
    if (at.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(at).overflowY)) return true
  return false
}

export type Follower = {
  toEnd: (anyway?: boolean) => void
  /** Stops following the end now (the view was put somewhere else, navigator.ts), as a
      scroll away from it does. What was opened there closed again, the view can be back at the
      end without a scroll, and a chat that fits in the view has nowhere to scroll to: once all is
      in place it follows the end again if it is there. `up`: the view goes up from there now, and
      however near the end it still is meanwhile, only a way back down ends this. */
  hold: (up?: boolean) => void
  /** The rows are in the column again, for the block that stood in their place while the chat's
      tab was further back. Some are as tall as they were only a moment later (a turn's files are
      read again), and the view the browser pulls up meanwhile was not scrolled by the reader: one
      at its end stays there. */
  redrawn: () => void
  stop: () => void
}

export function followEnd(
  box: HTMLElement,
  inner: HTMLElement,
  tell?: (far: number) => void,
): Follower {
  let stuck = true
  let frame = 0
  let at = 0
  let last = 0
  let put = -1
  /** How fast it moves now, px per ms. */
  let speed = 0
  // What blocks above the end grew since the last layout (GREW), and the box's height then.
  let grew = 0
  let tall = box.clientHeight
  // Sent to the end (Latest, a message sent): it glides there however far away it is.
  let sent = false
  // The column got shorter under the view: the scroll event the browser sends for it is ours.
  let clamped = false
  /** Where it was on its way when the browser pulled it up (`keepViews`). */
  let before = 0
  // Not following since `hold`, and the frame it looks in whether the view is at the end again.
  let held = false
  let settling = 0
  let placed = 0
  // The reader turned the wheel (or pressed a key) upwards: not following until they come back
  // down to the end. A smooth scroll starts with a pixel or two, less than the follower's own
  // step, and the follower's next step ended it: the first turns of the wheel did nothing.
  let away = false
  let seen = 0
  let unmoved = 0
  // Until when what comes in late is placed at once (`redrawn`).
  let late = 0
  // What the reader who scrolled up has at the view's top, and where the view was put for it: at
  // another width (the window dragged, a panel beside the chat) every message above is taller or
  // shorter, and the same scroll place shows another one. It is kept until they scroll, so a window
  // made small and large again ends where it began.
  let wide = inner.clientWidth
  let spot: Place | null = null
  let spotAt: number | null = null
  let spotUntil = 0
  let moving = 0
  const end = () => box.scrollHeight - box.clientHeight
  // An answer faster than the glide is hundreds of pixels ahead of it: followed, the end is not far,
  // and nobody needs the way back to it (Latest). Sent there, it is until it's there.
  const onFar = tell && ((far: number) => tell(stuck && !sent ? 0 : far))
  const place = (top: number) => {
    at = top
    put = Math.round(top)
    box.scrollTop = top
  }
  /** It goes on from where the view is now. */
  const onward = () => {
    at = box.scrollTop
    put = Math.round(at)
  }
  const forget = () => {
    spot = null
    spotAt = null
  }
  const look = () => {
    spot = placeAt(box, inner)
    spotAt = null
  }
  /** Puts what stood at the view's top back there; false: it is not in the page. */
  const back = () => {
    const shift = spot && awayFrom(spot, box, inner)
    if (shift === null) return false
    if (Math.abs(shift) >= 0.5) box.scrollTop += shift
    seen = spotAt = box.scrollTop
    // So near the end that a wider column ends before it: there is no way further down, so it
    // follows until a narrower one has room for the place again.
    stuck = end() - spotAt < 1
    if (stuck) {
      away = false
      at = put = Math.round(spotAt)
    }
    return true
  }
  /** The column is laid out for another width: the view stays at its end, or at the message it
      showed. All at once: this is no new text to glide to. The scrolls it causes (the browser holds
      the view inside a column that got shorter) are never the reader's. */
  const keep = () => {
    if (spot && !back()) forget()
    if (!spot && stuck) place(end())
  }
  const onMoving = () => {
    moving = performance.now() + MOVING_MS
  }
  const rewrap = (tell = true) => {
    const now = inner.clientWidth
    if (now === wide) return false
    // Folded away, or its rows out of the page (a tab at rest): placed once they are back.
    if (now === 0) return true
    if (spot && inner.querySelector(':scope > [data-space="rest"]')) return true
    wide = now
    speed = 0
    walks.held = false
    onMoving()
    keep()
    spotUntil = performance.now() + REWRAP_MS
    if (tell) {
      box.dispatchEvent(new Event(REWRAPPED))
      keep()
    }
    return true
  }
  const tick = (now: number) => {
    frame = 0
    before = 0
    if (!stuck) return
    const gap = end() - at
    if (gap < 0.5) {
      walks.held = false
      sent = false
      return place(end())
    }
    if (now - last > STALL_MS || now - stalls.at < AFTER_STALL_MS) {
      last = now
      speed = 0
      walks.held = false
      place(end())
      frame = requestAnimationFrame(tick)
      return
    }
    const passed = Math.min(64, Math.max(1, now - last))
    last = now
    const decay = Math.exp(-passed * PULL)
    const pulled = speed - gap * PULL
    const even = Math.min(gap, gap + (pulled * passed - gap) * decay)
    const move = sent ? gap * (1 - Math.exp(-passed / FOLLOW_MS)) : even
    const behind = gap > FAR_FROM
    const free = behind && walks.held
    walks.held = behind
    // Behind with the walks waiting, it moves at FAR_STEP per 60th of a second whatever the
    // display's frame rate (at 120 Hz the curve alone gave 12 px a frame).
    const far = FAR_STEP * Math.min(1, (gap - FAR_FROM) / FAR_ALL)
    const fast = free ? Math.max(move, Math.min(gap, (far * passed) / 16)) : move
    // While blocks still walk (not held yet), they may add their WALK to this frame after it: its
    // own step leaves room for that under 40 px, and a pixel for the view snapping to the
    // screen's pixels (sent to the end, it goes an eighth of the way).
    // A busy computer draws a third of the frames: sent to the end, each goes as much further.
    const glide = Math.max(
      free ? FAR_STEP : STEP,
      (gap / 8) * (sent ? Math.max(1, passed / 16) : 1),
    )
    const own = free || sent ? glide : Math.min(40 - WALK - 1, glide)
    const step = Math.min(fast, own)
    speed = step === even ? Math.max(0, (speed - pulled * PULL * passed) * decay) : step / passed
    place(at + step)
    frame = requestAnimationFrame(tick)
  }
  const toEnd = (anyway = false) => {
    if (anyway) {
      stuck = true
      held = false
      away = false
      sent = true
      forget()
      box.dispatchEvent(new Event(PUT))
    }
    if (!stuck) return
    if (reducedMotion()) return place(end())
    if (frame) return
    at = box.scrollTop
    speed = 0
    // From now, not from a frame ago: its first step was that of two frames, so it began with a
    // small jerk.
    last = performance.now()
    frame = requestAnimationFrame(tick)
  }
  const letGo = () => {
    if (!stuck || box.scrollTop <= 0) return
    const from = box.scrollTop
    // Heard late (the page was busy), the browser scrolled already: that was a move.
    const moved = put - from > 2
    seen = from
    away = true
    stuck = false
    sent = false
    walks.held = false
    cancelAnimationFrame(frame)
    frame = 0
    clearTimeout(unmoved)
    // Nothing scrolled after all (the key was another's): it goes on following.
    unmoved = window.setTimeout(() => {
      if (moved || !away || box.scrollTop !== from) return
      away = false
      stuck = true
      toEnd()
    }, UNMOVED_MS)
  }
  /** The reader has it in hand: what scrolls now is theirs. */
  const onTouch = () => {
    moving = 0
  }
  const onWheel = (e: WheelEvent) => {
    onTouch()
    if (e.deltaY < 0 && !e.ctrlKey && !e.shiftKey && !takesUp(e.target, box)) letGo()
  }
  const onKey = (e: KeyboardEvent) => {
    onTouch()
    if (e.defaultPrevented || !UP_KEYS.has(e.key)) return
    const { target } = e
    if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable]'))
      return
    if (!takesUp(target, box)) letGo()
  }
  const onScroll = () => {
    // Told before the observer is (the window's own resize had it laid out already), or by it.
    if (rewrap() || (spotAt !== null && Math.abs(box.scrollTop - spotAt) <= 1))
      return onFar?.(end() - box.scrollTop)
    if (spot && performance.now() < moving) {
      keep()
      return onFar?.(end() - box.scrollTop)
    }
    if (away) {
      const down = box.scrollTop > seen
      seen = box.scrollTop
      const far = end() - seen
      // Back down at the end: it follows again.
      if (down && far < NEAR) {
        away = false
        held = false
        stuck = true
        put = Math.round(seen)
        forget()
      } else look()
      return onFar?.(far)
    }
    // The browser pulled the view up because the column got shorter (a line above the end went
    // away): that scroll event can arrive after the next growth was laid out, and then read as
    // the reader having scrolled away. It is the follower's own, still at the end.
    if (clamped) {
      clamped = false
      if (stuck) return onFar?.(end() - box.scrollTop)
    }
    // Its own scroll is never the reader's, with a frame asked for or not: the scroll event
    // comes in the next frame, and text laid out by then (a long frame on a slow machine) put
    // the end more than NEAR away, so the follower stopped following for the rest of the answer.
    if ((frame || stuck) && Math.abs(box.scrollTop - put) <= 2)
      return onFar?.(end() - box.scrollTop)
    if (stuck && performance.now() < moving) {
      place(end())
      return onFar?.(0)
    }
    // The box is taller than when its size was last told (what was typed under it is gone, a card
    // there went), and the browser pulled the view up to the end of that moment. Text that came in
    // since is below it: heard before the observer, this read as the reader having scrolled away.
    const taller = box.clientHeight - tall
    if (stuck && tall > 0 && taller > 0 && box.scrollTop >= bottom - taller - 1) {
      onward()
      return onFar?.(end() - at)
    }
    // The reader went further down on the way to the end (the wheel, to be sure to see the last
    // words): that is not away from it, however far ahead a fast answer is. It goes on from there.
    if (frame && stuck && box.scrollTop > put) {
      onward()
      return onFar?.(end() - at)
    }
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    const far = end() - box.scrollTop
    stuck = far < NEAR
    if (stuck) {
      held = false
      forget()
    } else {
      walks.held = false
      look()
    }
    onFar?.(far)
  }
  const settle = () => {
    const far = end() - box.scrollTop
    if (!held || far >= NEAR) return
    held = false
    away = false
    stuck = true
    at = put = Math.round(box.scrollTop)
    forget()
    onFar?.(far)
  }
  const onGrew = (event: Event) => {
    grew += (event as CustomEvent<number>).detail
  }
  const onMeasured = () => {
    if (stuck && box.scrollTop < at) place(Math.min(end(), at))
  }
  // After layout and before the frame is drawn: what moved the end without new text (a block
  // above it walking to its new height, the box getting shorter because the dock grew) is
  // followed in this same frame, so the newest line is never drawn under the chat box; new text
  // at the end is glided to.
  let bottom = end()
  const watch = new ResizeObserver(() => {
    const was = bottom
    bottom = end()
    if (rewrap()) {
      grew = 0
      tall = box.clientHeight
      bottom = end()
      return onFar?.(bottom - box.scrollTop)
    }
    // Not where something else put the view meanwhile (Find, earlier turns that went in above).
    const kept = spotAt !== null && Math.abs(box.scrollTop - spotAt) <= 1
    if (spot && kept && performance.now() < spotUntil) back()
    // At the end of a wider column since, and it goes on there: that is its place now.
    else if (spot && stuck) forget()
    else if (spot && !placeStands(spot)) look()
    // Opened at the end, it has not scrolled since: what stands at its top is its place now.
    else if (!spot && held && !stuck && performance.now() >= moving) look()
    if (held) {
      cancelAnimationFrame(settling)
      // Only once it stands still for a frame: following a fold that still closes, the view
      // would go down with the end and up again.
      if (bottom < was)
        settling = requestAnimationFrame(() => {
          settling = requestAnimationFrame(settle)
        })
    }
    // The column got shorter below a reader who had scrolled up a little (a turn's work folded
    // up) and the browser put them at its end: there is no way further down from there, so it
    // follows again.
    if (away && bottom < was && bottom - box.scrollTop < 1) {
      away = false
      stuck = true
      put = Math.round(box.scrollTop)
      forget()
      onFar?.(0)
    }
    if (stuck && put > end() + 0.5) {
      clamped = true
      before = at
      at = put = Math.round(box.scrollTop)
    }
    const now = box.clientHeight
    const shift = grew + Math.max(0, tall - now)
    grew = 0
    tall = now
    // Scrolled up, the reader sends no more scroll events while the answer grows away below them.
    if (!stuck && now > 0) onFar?.(end() - box.scrollTop)
    if (inner.querySelector('[data-stay]')) return
    // More than the box shows laid out at once while following (what piled up while the window
    // drew slowly or not at all): at a glide's pace the newest line stayed under the chat box.
    const behind = end() - (frame ? at : box.scrollTop)
    const time = performance.now()
    const jump = time - stalls.at < AFTER_STALL_MS || (!sent && (behind > now || time < late))
    if (stuck && jump) {
      walks.held = false
      place(end())
      // With its frame asked for, the scroll this causes is known as its own: text laid out
      // before that scroll event no longer reads as the reader scrolling away from the end.
      return toEnd()
    }
    if (stuck && shift > 0 && !reducedMotion())
      place(Math.min(end(), (frame ? at : box.scrollTop) + shift))
    toEnd()
  })
  followers.set(box, {
    glides: () => stuck && frame !== 0,
    follows: () => stuck,
    keep: () => {
      if (stuck) place(frame ? Math.min(Math.max(at, before), end()) : end())
      before = 0
    },
    // On its way to the end it goes on from there: taken for the reader scrolling away, the rest
    // of a fast answer stayed under the chat box. Unless they did, and it is not heard yet.
    shifted: (from) => {
      if (stuck && Math.min(put, end()) - from <= 2) onward()
    },
  })
  watch.observe(inner)
  watch.observe(box)
  inner.addEventListener(GREW, onGrew)
  inner.addEventListener(MEASURED, onMeasured)
  box.addEventListener('scroll', onScroll, { passive: true })
  box.addEventListener('wheel', onWheel, { passive: true })
  box.addEventListener('keydown', onKey)
  box.addEventListener('pointerdown', onTouch, { passive: true })
  window.addEventListener('resize', onMoving)
  place(end())
  return {
    toEnd,
    hold: (up = false) => {
      box.dispatchEvent(new Event(PUT))
      stuck = false
      held = true
      away = up
      seen = box.scrollTop
      forget()
      sent = false
      walks.held = false
      cancelAnimationFrame(frame)
      frame = 0
      clearTimeout(placed)
      placed = window.setTimeout(settle, PUT_MS)
    },
    redrawn: () => {
      // As wide as another tab's panel left it meanwhile. React is still at it: the turn window
      // looks by itself (window.ts).
      if (rewrap(false) || !stuck) return
      late = performance.now() + LATE_MS
      place(end())
    },
    stop: () => {
      followers.delete(box)
      walks.held = false
      watch.disconnect()
      inner.removeEventListener(GREW, onGrew)
      inner.removeEventListener(MEASURED, onMeasured)
      box.removeEventListener('scroll', onScroll)
      box.removeEventListener('wheel', onWheel)
      box.removeEventListener('keydown', onKey)
      box.removeEventListener('pointerdown', onTouch)
      window.removeEventListener('resize', onMoving)
      clearTimeout(unmoved)
      clearTimeout(placed)
      cancelAnimationFrame(frame)
      cancelAnimationFrame(settling)
    },
  }
}
