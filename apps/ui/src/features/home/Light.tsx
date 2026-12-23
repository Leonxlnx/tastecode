import { useEffect, useLayoutEffect, useRef } from 'react'
import type { HomeLayout } from './layout'
import { runner, RUN_BEHIND, RUN_FROM, RUN_STILL, RUN_TO, type PaintBand } from './paint'
import { drawBand, pictureOf, stretchBand, whenIdle } from './picture'

/** Once along the band, slowly, then a moment of nothing. */
const RUN_MS = 5200
const PAUSE_MS = 1600
/** Cells switch, they do not glide: this many pictures a second show it, and cost next to nothing. */
const RATE = 12

/** Where the light stands at a time, the same for every band of the window; none in the pause. */
function headAt(time: number): number {
  const t = (time % (RUN_MS + PAUSE_MS)) / RUN_MS
  // The tail leaves the band too.
  return RUN_FROM + t * (RUN_TO + RUN_BEHIND - RUN_FROM)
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
  /** An agent works on this chat: light goes along the band, again and again. */
  runs?: boolean
  /** It may move now. Else the light stands in the bend, where it is seen best. */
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

  useEffect(() => {
    if (!runs || !live || sliding) return
    const pictureAt = runner(band)
    const step = () => {
      if (canvas.current && drawn.current)
        drawBand(canvas.current, pictureAt(headAt(performance.now())), band.cell, cy)
    }
    const timer = window.setInterval(step, 1000 / RATE)
    return () => {
      clearInterval(timer)
      if (canvas.current) drawBand(canvas.current, pictureOf(band, RUN_STILL), band.cell, cy)
    }
  }, [band, cy, runs, live, sliding])

  return <canvas ref={canvas} className="f-home__light" style={{ left: cx }} aria-hidden />
}
