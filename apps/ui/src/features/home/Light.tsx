import { useEffect, useLayoutEffect, useRef } from 'react'
import { reducedMotion } from '../../pages/motion'
import type { HomeLayout } from './layout'
import { headAt, paintBand, runner, RUN_STILL, type PaintBand } from './paint'
import { drawBand, pictureOf, stretchBand, whenIdle } from './picture'

/** How long the light takes to its place in the bend, and from there out of the band. */
const COME_MS = 2400
const GO_MS = 1800
/** Cells switch, they do not glide: this many pictures a second show it, and cost next to nothing. */
const RATE = 12
/** So long a page that may not move just now is waited for, before the light simply stands there. */
const SOON_MS = 300

/** What the light does: `since` is when it set off to its place (`runs`), or out of the band. */
interface Pass {
  runs: boolean
  since: number
}

/** Where the light stands now, `null` where there is none; `moves` while it is on its way. */
function lightAt({ runs, since }: Pass): { head: number | null; moves: boolean } {
  const share = (performance.now() - since) / (runs ? COME_MS : GO_MS)
  if (share >= 1) return { head: runs ? RUN_STILL : null, moves: false }
  return { head: headAt(share, runs), moves: true }
}

/** The picture of a band as it stands: one that is on its way is not worth keeping. */
const pictureNow = (band: PaintBand, pass: Pass) => {
  const { head, moves } = lightAt(pass)
  return moves ? paintBand(band, head) : pictureOf(band, head)
}

/** One band's light, on a canvas whose left edge is the bend's centre. */
export function Light({
  band,
  layout,
  idle,
  sliding = false,
  runs = false,
  live = false,
}: {
  band: PaintBand
  layout: Pick<HomeLayout, 'cx' | 'cy'>
  /** Its first picture waits for the page's next free moment, and fades in. */
  idle?: boolean
  /** The page's size changes with every frame: the picture there is follows the band's shape, and a
      new one is drawn when the page has come to rest. */
  sliding?: boolean
  /** An agent works on this chat: light stands in the band's bend. It comes there along the band
      when the work begins, or you first see that it has, and goes on out of it when it ends. */
  runs?: boolean
  /** It may move now. */
  live?: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  /** The band whose picture is on the canvas. */
  const drawn = useRef<PaintBand>(null)
  const pass = useRef<Pass>({ runs: false, since: -Infinity })
  const { cx, cy } = layout
  useLayoutEffect(() => {
    if (pass.current.runs !== runs)
      pass.current = { runs, since: reducedMotion() ? -Infinity : performance.now() }
    const draw = () => {
      if (!canvas.current) return
      drawBand(canvas.current, pictureNow(band, pass.current), band.cell, cy)
      canvas.current.dataset['drawn'] = ''
      drawn.current = band
    }
    if (sliding && drawn.current && canvas.current)
      return stretchBand(canvas.current, drawn.current, band, cy)
    // Later ones come with the shapes they lie in, before either is painted.
    if (idle && !drawn.current) return whenIdle(draw)
    draw()
  }, [band, cy, idle, sliding, runs])

  useEffect(() => {
    if (sliding || !lightAt(pass.current).moves) return
    const show = () => {
      if (canvas.current && drawn.current)
        drawBand(canvas.current, pictureNow(band, pass.current), band.cell, cy)
    }
    if (!live) {
      const timer = setTimeout(() => {
        pass.current = { runs, since: -Infinity }
        show()
      }, SOON_MS)
      return () => clearTimeout(timer)
    }
    const pictureAt = runner(band)
    const timer = window.setInterval(() => {
      const { head, moves } = lightAt(pass.current)
      if (!moves || head === null) {
        clearInterval(timer)
        show()
      } else if (canvas.current && drawn.current)
        drawBand(canvas.current, pictureAt(head), band.cell, cy)
    }, 1000 / RATE)
    return () => clearInterval(timer)
  }, [band, cy, runs, live, sliding])

  return <canvas ref={canvas} className="f-home__light" style={{ left: cx }} aria-hidden />
}
