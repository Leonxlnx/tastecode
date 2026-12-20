/**
 * The first start's moves (Onboarding.tsx), with the Web Animations API on transform and opacity
 * only, and nothing left running once a move has landed. One idea carries the flow: the agents
 * gather into one calm place. So the things that persist move, and only words swap:
 *
 * - The flock: the six agents' marks are one set of objects over every step. Each step says where
 *   they rest (slots, steps.tsx); `placeFlock` moves each mark from wherever it is to its slot,
 *   or lets it go where a step has no place for it. On the first paint they gather from
 *   scattered places into the welcome's row.
 * - The surface: one calm panel behind every step. When its height changes it moves there in
 *   one continuous scale from its top edge (`resizeSurface`).
 * - Words: the leaving step's words go first and are fully out before the new ones come in
 *   (`wordsOut`; the entrances wait for it in onboard.css).
 * - The finish (`leaveInto`): the surface becomes the chat box, the signed-in marks land on the
 *   model picker, and the window's ground settles into New chat's card.
 *
 * The curves and lengths are the designer's tokens (tokens.css), read where they are set.
 */

/** Reduced motion, or a page that cannot animate (tests): every state is reached at once. */
export function stillMotion(): boolean {
  if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return true
  return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

/** A length token in ms. The built stylesheet may write 260ms as .26s. */
export function ms(name: string, fallback: number) {
  const raw = token(name, '')
  const value = parseFloat(raw)
  if (!Number.isFinite(value)) return fallback
  return /\d\s*s$/.test(raw) ? value * 1000 : value
}

const rail = () => token('--ease-rail', 'cubic-bezier(0.32, 0.72, 0, 1)')
const easeOut = () => token('--ease-out', 'cubic-bezier(0.23, 1, 0.32, 1)')
const dock = () => token('--ease-dock', 'cubic-bezier(0.45, 0, 0.2, 1)')

/** How long the leaving words take; the new words wait this long (onboard.css, --f-onboard-out). */
export const WORDS_OUT_MS = 140

/** The size a mark is drawn at; every place scales it from this. */
export const MARK = 40

/** Where a mark rests: its centre in the layer and its drawn size. */
export type Spot = { x: number; y: number; size: number }

const transformOf = (spot: Spot) =>
  `translate(${spot.x - MARK / 2}px, ${spot.y - MARK / 2}px) scale(${spot.size / MARK})`

/** Each slot of `within`, as a spot in `layer`'s coordinates. */
export function spotsOf(within: HTMLElement, layer: HTMLElement): Map<string, Spot> {
  const box = layer.getBoundingClientRect()
  const spots = new Map<string, Spot>()
  for (const slot of within.querySelectorAll<HTMLElement>('[data-slot]')) {
    const at = slot.getBoundingClientRect()
    if (at.width === 0) continue
    spots.set(slot.dataset.slot!, {
      x: at.left - box.left + at.width / 2,
      y: at.top - box.top + at.height / 2,
      size: at.width,
    })
  }
  return spots
}

/** Where each mark was scattered before the welcome gathers it: around its place, near and far. */
const SCATTER: readonly [number, number][] = [
  [-190, 70],
  [-120, 110],
  [-50, 90],
  [50, 100],
  [120, 120],
  [190, 80],
]

export type FlockMove = 'gather' | 'move' | 'instant'

/**
 * Moves every mark of `marks` (keyed by agent) to its spot, or lets it go when it has none.
 * `kept` holds where each mark is meant to be, so a mark already there is left alone.
 */
export function placeFlock(
  marks: Map<string, HTMLElement>,
  spots: Map<string, Spot>,
  kept: Map<string, Spot | null>,
  how: FlockMove,
) {
  const still = how === 'instant' || stillMotion()
  let at = 0
  for (const [id, el] of marks) {
    const to = spots.get(id) ?? null
    const was = kept.get(id)
    const index = at++
    if (
      was !== undefined &&
      ((was === null && to === null) ||
        (was &&
          to &&
          Math.abs(was.x - to.x) < 0.5 &&
          Math.abs(was.y - to.y) < 0.5 &&
          was.size === to.size))
    )
      continue
    kept.set(id, to)
    // Where it is drawn now, mid-move included, before anything is cancelled.
    const now = getComputedStyle(el)
    const fromTransform = now.transform === 'none' ? '' : now.transform
    const fromOpacity = now.opacity
    for (const one of el.getAnimations?.() ?? []) one.cancel()
    if (to) {
      el.style.transform = transformOf(to)
      el.style.opacity = '1'
    } else el.style.opacity = '0'
    if (still) continue
    if (how === 'gather' && to) {
      const [dx, dy] = SCATTER[index % SCATTER.length]!
      el.animate(
        [
          { transform: transformOf({ ...to, x: to.x + dx, y: to.y + dy }), opacity: 0 },
          { opacity: 1, offset: 0.45 },
          { transform: transformOf(to), opacity: 1 },
        ],
        // The gathering: slightly offset, no overshoot.
        { duration: 620, delay: 200 + index * 25, easing: easeOut(), fill: 'backwards' },
      )
    } else if (to && was) {
      el.animate(
        [{ transform: fromTransform || transformOf(was) }, { transform: transformOf(to) }],
        // Everything else holds still for a beat, then the mark travels slowly enough to follow.
        { duration: 720, delay: 60, easing: rail(), fill: 'backwards' },
      )
    } else if (to) {
      // Back into the flow (a step that has a place for it again): it appears in place.
      el.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 220,
        delay: WORDS_OUT_MS,
        easing: easeOut(),
        fill: 'backwards',
      })
    } else {
      // No place on this step: it goes with the words.
      el.animate([{ opacity: fromOpacity }, { opacity: 0 }], {
        duration: WORDS_OUT_MS,
        easing: dock(),
      })
    }
  }
}

/** The surface's height moves to its new one in one continuous scale from its top edge. */
export function resizeSurface(surface: HTMLElement, from: number, to: number) {
  if (stillMotion() || from <= 0 || to <= 0 || Math.abs(from - to) < 1) return
  for (const one of surface.getAnimations?.() ?? []) one.cancel()
  surface.animate([{ transform: `scaleY(${from / to})` }, { transform: 'none' }], {
    duration: ms('--dur-rail', 380) + 60,
    easing: rail(),
  })
}

/** The leaving step's words as a still copy that is fully gone before the new words come in. */
export function wordsOut(from: HTMLElement, layer: HTMLElement, dir: 1 | -1): HTMLElement {
  const copy = from.cloneNode(true) as HTMLElement
  for (const el of copy.querySelectorAll('[id]')) el.removeAttribute('id')
  for (const el of copy.querySelectorAll('[data-slot]')) el.removeAttribute('data-slot')
  copy.removeAttribute('role')
  copy.removeAttribute('aria-labelledby')
  copy.removeAttribute('aria-describedby')
  delete copy.dataset.enter
  copy.classList.add('f-onboard__echo')
  copy.inert = true
  const was = from.getBoundingClientRect()
  const box = layer.getBoundingClientRect()
  Object.assign(copy.style, {
    position: 'absolute',
    left: `${was.left - box.left}px`,
    top: `${was.top - box.top}px`,
    width: `${was.width}px`,
    margin: '0',
  })
  layer.replaceChildren(copy)
  const move = copy.animate(
    [
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: `translateY(${-dir * 8}px)` },
    ],
    { duration: WORDS_OUT_MS, easing: dock(), fill: 'forwards' },
  )
  move.onfinish = () => copy.remove()
  return copy
}

/** `el`'s rectangle moved onto `onto`, as one transform from its top left corner. */
function onto(el: DOMRect, target: DOMRect) {
  return `translate(${target.left - el.left}px, ${target.top - el.top}px) scale(${
    target.width / el.width
  }, ${target.height / el.height})`
}

/**
 * The finish, in order: the words go; the surface moves onto the chat box and the signed-in marks
 * land on its model picker; then the window's ground settles into New chat's card, so the sidebar
 * and the tabs arrive around it; last, the whole layer lets go onto the app under it. `done` runs
 * once it has.
 */
export function leaveInto(
  parts: {
    dialog: HTMLElement
    ground: HTMLElement
    surface: HTMLElement
    words: HTMLElement[]
    marks: HTMLElement[]
  },
  done: () => void,
) {
  const card = document.querySelector<HTMLElement>('.nd-body[data-on]')
  const box = card?.querySelector<HTMLElement>('.yl-chat__card')
  const picker = card?.querySelector<HTMLElement>('.yl-chat__model')
  const out = dock()
  const move = rail()
  for (const words of parts.words)
    words.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: WORDS_OUT_MS,
      easing: out,
      fill: 'forwards',
    })
  const surfaceAt = parts.surface.getBoundingClientRect()
  const boxAt = box?.getBoundingClientRect()
  if (boxAt && boxAt.width > 0 && surfaceAt.width > 0) {
    parts.surface.style.transformOrigin = '0 0'
    parts.surface.animate([{ transform: 'none' }, { transform: onto(surfaceAt, boxAt) }], {
      duration: 360,
      delay: 40,
      easing: move,
      fill: 'forwards',
    })
  }
  const pickerAt = picker?.getBoundingClientRect()
  for (const mark of parts.marks) {
    if (mark.style.opacity === '0') continue
    const from = getComputedStyle(mark).transform
    const to = pickerAt
      ? `translate(${pickerAt.left + 10 - MARK / 2}px, ${pickerAt.top + pickerAt.height / 2 - MARK / 2}px) scale(${14 / MARK})`
      : from
    mark.animate(
      [
        { transform: from, opacity: 1 },
        { transform: to, opacity: 1, offset: 0.8 },
        { transform: to, opacity: 0 },
      ],
      { duration: 420, delay: 40, easing: move, fill: 'forwards' },
    )
  }
  const whole = parts.ground.getBoundingClientRect()
  const cardAt = card?.getBoundingClientRect()
  if (cardAt && cardAt.width > 0 && whole.width > 0)
    parts.ground.animate([{ transform: 'none' }, { transform: onto(whole, cardAt) }], {
      duration: 380,
      delay: 200,
      easing: move,
      fill: 'forwards',
    })
  const end = parts.dialog.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 240,
    delay: 300,
    easing: out,
    fill: 'forwards',
  })
  let ran = false
  const finish = () => {
    if (ran) return
    ran = true
    done()
  }
  end.onfinish = finish
  end.oncancel = finish
}
