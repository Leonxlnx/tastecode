/**
 * The first start's moves between steps (Onboarding.tsx), with the Web Animations API on
 * transform and opacity only, and nothing left running once a move has landed:
 *
 * - echoOut: the step that leaves, as a still copy that moves off in the direction of travel.
 * - captureCarry / carryIn: an element on both steps under the same `data-carry` key (an
 *   agent's mark) flies from where it was to where it is now, so the agents seen on the welcome
 *   are the ones that get a row each.
 * - leaveInto: the finish. The step's words go first, then the window's own surface settles
 *   into New chat's card under it, so the app arrives around the backdrop instead of after a cut.
 *
 * The curves and lengths are the designer's tokens (tokens.css), read where they are set.
 */

export type Carried = Map<string, DOMRect>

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

export function captureCarry(from: HTMLElement): Carried {
  const carried: Carried = new Map()
  for (const el of from.querySelectorAll<HTMLElement>('[data-carry]'))
    carried.set(el.dataset.carry!, el.getBoundingClientRect())
  return carried
}

/** Flies each element of `into` that was carried from its old place; answers the keys flown. */
export function carryIn(into: HTMLElement, carried: Carried): string[] {
  const flown: string[] = []
  const easing = token('--ease-rail', 'cubic-bezier(0.32, 0.72, 0, 1)')
  for (const el of into.querySelectorAll<HTMLElement>('[data-carry]')) {
    const key = el.dataset.carry!
    const was = carried.get(key)
    if (!was) continue
    const now = el.getBoundingClientRect()
    if (now.width === 0 || was.width === 0) continue
    const dx = was.left + was.width / 2 - (now.left + now.width / 2)
    const dy = was.top + was.height / 2 - (now.top + now.height / 2)
    const scale = was.width / now.width
    el.animate(
      [{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transform: 'none' }],
      // A little longer than the rail: a mark crossing the window travels further than a panel.
      { duration: 560, easing, fill: 'backwards' },
    )
    flown.push(key)
  }
  return flown
}

/** The leaving step as a still copy over the new one, moving off the way the person goes. */
export function echoOut(from: HTMLElement, layer: HTMLElement, dir: 1 | -1): HTMLElement {
  const copy = from.cloneNode(true) as HTMLElement
  for (const el of copy.querySelectorAll('[id]')) el.removeAttribute('id')
  copy.removeAttribute('role')
  copy.removeAttribute('aria-labelledby')
  copy.removeAttribute('aria-describedby')
  delete copy.dataset.enter
  delete copy.dataset.carried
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
      { opacity: 0, transform: `translateX(${-dir * 36}px)` },
    ],
    { duration: ms('--dur-slow', 260), easing: token('--ease-dock', 'ease-in'), fill: 'forwards' },
  )
  // Gone once it has played out; a copy left by a move cut short goes with the next one.
  move.onfinish = () => copy.remove()
  return copy
}

/**
 * The finish: the words fade up and away, then the surface (the ground with its backdrop)
 * settles onto New chat's card and lets go; `done` runs once it has.
 */
export function leaveInto(ground: HTMLElement, stage: HTMLElement, done: () => void) {
  const easing = token('--ease-rail', 'cubic-bezier(0.32, 0.72, 0, 1)')
  const out = token('--ease-dock', 'ease-in')
  stage.animate(
    [
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: 'translateY(-10px) scale(0.985)' },
    ],
    { duration: 240, easing: out, fill: 'forwards' },
  )
  const card = document.querySelector<HTMLElement>('.nd-body[data-on]')
  const at = card?.getBoundingClientRect()
  const whole = ground.getBoundingClientRect()
  let settle: Animation
  if (at && at.width > 0 && at.height > 0 && whole.width > 0 && whole.height > 0) {
    const onto = `translate(${at.left - whole.left}px, ${at.top - whole.top}px) scale(${
      at.width / whole.width
    }, ${at.height / whole.height})`
    settle = ground.animate(
      [
        { transform: 'none', opacity: 1, offset: 0 },
        { transform: onto, opacity: 1, offset: 0.78 },
        { transform: onto, opacity: 0, offset: 1 },
      ],
      { duration: 680, delay: 140, easing, fill: 'forwards' },
    )
  } else {
    settle = ground.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 360,
      delay: 140,
      easing: out,
      fill: 'forwards',
    })
  }
  let ran = false
  const end = () => {
    if (ran) return
    ran = true
    done()
  }
  settle.onfinish = end
  settle.oncancel = end
}
