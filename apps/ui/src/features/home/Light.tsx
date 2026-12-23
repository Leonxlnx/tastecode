import { useEffect, useLayoutEffect, useRef } from 'react'
import type { HomeLayout } from './layout'
import { runner, RUN_BEHIND, RUN_FROM, RUN_STILL, RUN_TO, type PaintBand } from './paint'
import { drawBand, pictureOf, stretchBand, whenIdle } from './picture'

/** Once along the band, slowly. */
const RUN_MS = 4200
/** Cells switch, they do not glide: this many pictures a second show it, and cost next to nothing. */
const RATE = 12

/** Where the light stands after a share of its way; its tail leaves the band too. */
const headAt = (t: number) => RUN_FROM + t * (RUN_TO + RUN_BEHIND - RUN_FROM)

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
  /** An agent works on this chat: light stands in the band's bend. It comes along the band when the
      work begins, or you first see that it has, and once more when it ends. */
  runs?: boolean
  /** It may move now. */
  live?: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  /** The band whose picture is on the canvas. */
  const drawn = useRef<PaintBand>(null)
  const { cx, cy } = layout
  useLayoutEffect(() => {
    const draw = () => {
      if (!canvas.current) return
      drawBand(canvas.current, pictureOf(band, runs ? RUN_STILL : null), band.cell, cy)
      canvas.current.dataset['drawn'] = ''
      drawn.current = band
    }
    if (sliding && drawn.current && canvas.current)
      return stretchBand(canvas.current, drawn.current, band, cy)
    // Later ones come with the shapes they lie in, before either is painted.
    if (idle && !drawn.current) return whenIdle(draw)
    draw()
  }, [band, cy, idle, sliding, runs])

  /** When it last set off, and whether that was at a beginning. */
  const pass = useRef({ runs: false, since: -Infinity })
  useEffect(() => {
    const now = performance.now()
    if (live && pass.current.runs !== runs) pass.current = { runs, since: now }
    const { since } = pass.current
    if (!live || sliding || now - since >= RUN_MS) return
    const pictureAt = runner(band)
    const rest = () => {
      clearInterval(timer)
      if (canvas.current && drawn.current)
        drawBand(canvas.current, pictureOf(band, runs ? RUN_STILL : null), band.cell, cy)
    }
    const step = () => {
      const share = (performance.now() - since) / RUN_MS
      if (share >= 1) rest()
      else if (canvas.current && drawn.current)
        drawBand(canvas.current, pictureAt(headAt(share)), band.cell, cy)
    }
    const timer = window.setInterval(step, 1000 / RATE)
    return rest
  }, [band, cy, runs, live, sliding])

  return <canvas ref={canvas} className="f-home__light" style={{ left: cx }} aria-hidden />
}
