/**
 * Going to one step of a chat from outside it (Background tasks' "Show in chat"). A step may be
 * behind two folds (a turn's work, a run of steps), and of a long run only the rows near the view
 * are drawn (LongRows): its folds are opened, then the view goes near it until its row is there.
 */
import type { ChatRowOf, Row } from './rows'

export type StepPlace = {
  turn: number
  /** The row it is in: its own, or its helper's. */
  step: string
  /** What has to be open for it to be seen, itself included. */
  folds: string[]
  /** The turn's steps in order, to tell how far off a drawn one is. */
  order: ReadonlyMap<string, number>
}

const inner = (row: ChatRowOf): Row[] =>
  row.kind === 'steps' ? [row] : row.kind === 'item' ? [] : row.from

type Step = Extract<Row, { kind: 'steps' }>['items'][number]

/** The row a step is drawn in: its own, or the one of the helper it is a step of. */
function topmost(items: readonly Step[], step: Step): Step {
  const parent = step.kind === 'tool' ? step.parent : undefined
  const above = parent === undefined ? undefined : items.find((item) => item.id === parent)
  return above ? topmost(items, above) : step
}

export function placeOfStep(rows: readonly ChatRowOf[], step: string): StepPlace | null {
  for (const row of rows) {
    for (const run of inner(row)) {
      if (run.kind !== 'steps') continue
      const itself = run.items.find((item) => item.id === step)
      if (!itself) continue
      const found = topmost(run.items, itself)
      const order = new Map<string, number>()
      for (const one of rows)
        if (one.turn === row.turn)
          for (const each of inner(one))
            if (each.kind === 'steps') for (const item of each.items) order.set(item.id, order.size)
      return {
        turn: row.turn,
        step: found.id,
        folds: [
          ...(row.kind === 'steps' || row.kind === 'item' ? [] : [row.id]),
          `steps:${run.items[0]!.id}`,
          found.id,
        ],
        order,
      }
    }
  }
  return null
}

/** About a step's row with its gap, until the real ones are there (LongRows). */
const ROW_PX = 29
/** The folds' own motion is over by then (desktop.css, .yl-acc). */
const STILL_FRAMES = 18
const MOST_FRAMES = 150

/** Puts the step's row a little under the view's top, frame by frame until it stays there. */
export function goToStep(box: HTMLElement, column: HTMLElement, place: StepPlace) {
  const target = place.order.get(place.step) ?? 0
  let still = 0
  let frames = 0
  let went: number | null = null
  const near = () => {
    // The person scrolls: it is their view.
    if (went !== null && Math.abs(box.scrollTop - went) > 2 && still > 0) return
    const line = box.getBoundingClientRect().top + box.clientHeight / 4
    const row = column.querySelector<HTMLElement>(`[data-step="${CSS.escape(place.step)}"]`)
    let by = 0
    if (row?.getClientRects().length) {
      by = row.getBoundingClientRect().top - line
      still = Math.abs(by) < 1 ? still + 1 : 1
    } else {
      let nearest: { el: HTMLElement; off: number } | null = null
      for (const el of column.querySelectorAll<HTMLElement>('[data-step]')) {
        const at = place.order.get(el.dataset['step']!)
        if (at === undefined || !el.getClientRects().length) continue
        const off = target - at
        if (!nearest || Math.abs(off) < Math.abs(nearest.off)) nearest = { el, off }
      }
      if (nearest) by = nearest.el.getBoundingClientRect().top + nearest.off * ROW_PX - line
    }
    if (Math.abs(by) >= 1) box.scrollTop += by
    went = box.scrollTop
    if (still < STILL_FRAMES && ++frames < MOST_FRAMES) requestAnimationFrame(near)
  }
  near()
}
