import { useLayoutEffect, useRef } from 'react'
import type { HomeLayout } from './layout'
import type { PaintBand } from './paint'
import { drawBand, whenIdle } from './picture'

/** One band's light, on a canvas whose left edge is the bend's centre. */
export function Light({
  band,
  layout,
  idle,
}: {
  band: PaintBand
  layout: Pick<HomeLayout, 'cx' | 'cy'>
  /** Its first picture waits for the page's next free moment, and fades in. */
  idle?: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drawn = useRef(false)
  const { cx, cy } = layout
  useLayoutEffect(() => {
    const draw = () => {
      if (!canvas.current) return
      drawBand(canvas.current, band, cy)
      canvas.current.dataset['drawn'] = ''
      drawn.current = true
    }
    // Later ones come with the shapes they lie in, before either is painted.
    if (idle && !drawn.current) return whenIdle(draw)
    draw()
  }, [band, cy, idle])
  return <canvas ref={canvas} className="f-home__light" style={{ left: cx }} aria-hidden />
}
