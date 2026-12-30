/**
 * The way to a step of a chat from elsewhere (the row of a helper, from the panel's Subagents):
 * its turn is drawn, what is folded over it opens, and its row comes to rest under the view's top.
 */
import type { ChatRowOf, Row } from './rows'

/** Where a step stands: its row (`step`), its turn, its run and place in that, and the folds over
    it, the outer one first. */
export type StepPlace = {
  step: string
  turn: number
  run: string
  at: number
  of: number
  folds: string[]
}

function inRow(row: Row, step: string): StepPlace | undefined {
  if (row.kind !== 'steps') return undefined
  // One that was asked first, or started by a script, stands in a row with an id of its own.
  const at = row.items.findIndex(
    (one) => one.id === step || (one.kind === 'tool' && one.step === step),
  )
  if (at < 0) return undefined
  const run = row.items[0]!.id
  const one = row.items[at]!
  // A helper's own step is in the row of the call that started it.
  const parent = one.kind === 'tool' ? one.parent : undefined
  const inside = parent !== undefined && row.items.some((other) => other.id === parent)
  return {
    step: one.id,
    turn: row.turn,
    run,
    at,
    of: row.items.length,
    folds: [`steps:${run}`, ...(inside ? [parent] : [])],
  }
}

export function stepAt(rows: readonly ChatRowOf[], step: string): StepPlace | undefined {
  for (const row of rows) {
    if (row.kind !== 'work' && row.kind !== 'earlier') {
      const found = inRow(row, step)
      if (found) return found
      continue
    }
    for (const inner of row.rows) {
      const found = inRow(inner, step)
      if (found) return { ...found, turn: row.turn, folds: [row.id, ...found.folds] }
    }
  }
  return undefined
}

/** How long the row is looked for, and kept in its place while the folds over it open (ms). */
const LOOK_MS = 900
/** How long it has to stand still to be there (ms). */
const STILL_MS = 260
/** The room over it, so what the agent said before is in sight too (px). */
const OVER = 56

const closed = (el: Element) => el.closest('.yl-acc:not([data-open])') !== null

/**
 * Brings a step that is in the page (its turn is drawn) under `line()`, the view's top. `open`
 * opens a fold; only what hides it is opened. Your own scrolling or a key ends it at once.
 */
export function bringStep({
  box,
  column,
  place,
  open,
  line,
}: {
  box: HTMLElement
  column: HTMLElement
  place: StepPlace
  open: (fold: string) => void
  line: () => number
}): () => void {
  const find = () => column.querySelector<HTMLElement>(`[data-step="${CSS.escape(place.step)}"]`)
  const there = find()
  if (!there || closed(there)) for (const fold of place.folds) open(fold)
  const began = performance.now()
  let still = began
  let frame = 0
  const byHand = ['wheel', 'pointerdown', 'keydown'] as const
  const stop = () => {
    cancelAnimationFrame(frame)
    for (const kind of byHand) window.removeEventListener(kind, stop)
  }
  const look = () => {
    const now = performance.now()
    const el = find()
    if (el && !closed(el)) {
      const was = box.scrollTop
      box.scrollTop += el.getBoundingClientRect().top - line() - OVER
      if (Math.abs(box.scrollTop - was) > 0.5) still = now
      if (now - still > STILL_MS) {
        stop()
        // Marked for a moment: among forty rows like it, which one was meant (chat.css).
        el.setAttribute('data-led-to', '')
        setTimeout(() => el.removeAttribute('data-led-to'), 1600)
        return
      }
    } else {
      // Of a run of thousands only the rows near the view are drawn (LongRows): go to about there.
      const run = column.querySelector(`[data-run="${CSS.escape(place.run)}"]`)
      if (run) {
        const { top, height } = run.getBoundingClientRect()
        box.scrollTop += top + (height * place.at) / place.of - line() - OVER
      }
    }
    if (now - began > LOOK_MS + STILL_MS) return stop()
    frame = requestAnimationFrame(look)
  }
  for (const kind of byHand) window.addEventListener(kind, stop, { passive: true })
  look()
  return stop
}
