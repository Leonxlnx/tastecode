import { memo, useEffect, useRef } from 'react'
import { setFieldSurface, startFieldCanvas, type FieldSurface } from '../app-background-field.js'

/**
 * The window's dither field (see app-background-field.ts): one canvas over
 * the whole .app-bg layer, a buffer pixel per cell. Its one prop changes with
 * the page shown and it reads no store, so a streamed delta never reaches it.
 */
export const AppBackgroundField = memo(function AppBackgroundField(props: {
  surface: FieldSurface
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { surface } = props
  // Before the canvas starts, so its first frame already has the page's light.
  useEffect(() => setFieldSurface(surface), [surface])
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    return startFieldCanvas(element)
  }, [])
  return <canvas ref={canvas} className="app-bg__field" aria-hidden />
})
