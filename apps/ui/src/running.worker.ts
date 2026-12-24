/**
 * The app's one sign for work under way: three cells, lit one after the other, as on the bands of
 * New chat (styles/features/home.css, `f-home__busy`). Drawn here, off the page's own thread, and
 * only as often as a cell changes.
 */
export type RunningMessage =
  | { type: 'add'; id: number; canvas: OffscreenCanvas; color: string }
  | { type: 'set'; id: number; color?: string; shown?: boolean }
  | { type: 'park'; id: number }
  | { type: 'scale'; dpr: number }
  | { type: 'still'; still: boolean }

type Mark = {
  canvas: OffscreenCanvas
  ctx: OffscreenCanvasRenderingContext2D
  color: string
  shown: boolean
}

const CELL = 4
const GAP = 2
/** A cell keeps each of its strengths for two steps; the next cell is one step behind. */
const STEP_MS = 250
const LIT = [1, 1, 0.55, 0.55, 0.25, 0.25]
const STILL = [0.45, 0.7, 1]

const marks = new Map<number, Mark>()
let dpr = 1
let still = false
let timer: ReturnType<typeof setTimeout> | undefined

function paint({ canvas, ctx, color }: Mark, step: number) {
  const scale = canvas.width / 16
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = color
  for (let cell = 0; cell < 3; cell++) {
    ctx.globalAlpha = still ? STILL[cell]! : LIT[(step - cell + LIT.length) % LIT.length]!
    // On whole pixels of the screen: a cell has hard edges at every scale.
    const from = Math.round(cell * (CELL + GAP) * scale)
    const top = Math.round(((16 - CELL) / 2) * scale)
    ctx.fillRect(from, top, Math.round(CELL * scale), Math.round(CELL * scale))
  }
}

/** Every sign is at the same step, wherever it came in. */
function draw() {
  clearTimeout(timer)
  const showing = [...marks.values()].filter((mark) => mark.shown && mark.color)
  if (showing.length === 0) return
  const now = performance.now()
  for (const mark of showing) paint(mark, Math.floor(now / STEP_MS) % LIT.length)
  if (!still) timer = setTimeout(draw, STEP_MS - (now % STEP_MS) + 1)
}

function size(mark: Mark) {
  const side = Math.max(1, Math.round(16 * dpr))
  if (mark.canvas.width !== side) mark.canvas.width = mark.canvas.height = side
}

addEventListener('message', (event: MessageEvent<RunningMessage>) => {
  const said = event.data
  if (said.type === 'add') {
    const ctx = said.canvas.getContext('2d')
    if (!ctx) return
    const mark: Mark = { canvas: said.canvas, ctx, color: said.color, shown: false }
    size(mark)
    marks.set(said.id, mark)
  } else if (said.type === 'set') {
    const mark = marks.get(said.id)
    if (!mark) return
    if (said.color !== undefined) mark.color = said.color
    if (said.shown !== undefined) mark.shown = said.shown
  } else if (said.type === 'park') {
    const mark = marks.get(said.id)
    if (!mark) return
    mark.shown = false
    mark.ctx.clearRect(0, 0, mark.canvas.width, mark.canvas.height)
  } else if (said.type === 'scale') {
    dpr = said.dpr
    for (const mark of marks.values()) size(mark)
  } else {
    still = said.still
  }
  draw()
})
