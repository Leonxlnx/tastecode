import { memo, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { setFieldSurface, startFieldCanvas, type FieldSurface } from '../app-background-field.js'

/**
 * The dither field (see app-background-field.ts), in the stage as Sable has
 * it: the canvas is put into the .stage element, behind its content, so it is
 * the sheet's own ground and neither the sidebar nor the gutters carry it.
 * The Settings miniature passes `windowWidth` and keeps the canvas where it
 * renders it. Its props change with the page shown or a setting and it reads
 * no store, so a streamed delta never reaches it.
 */
export const AppBackgroundField = memo(function AppBackgroundField(props: {
  /** The page the window shows; left out by the Settings miniature, which follows the window's. */
  surface?: FieldSurface | undefined
  /** How strongly the cells are drawn (Effect > Dither passes its Dim); 1 by default. */
  strength?: number | undefined
  /** The stage width a miniature stands for; with it the canvas stays where it is rendered. */
  windowWidth?: number | undefined
}) {
  const { surface, strength, windowWidth } = props
  const inPlace = windowWidth !== undefined
  const [stage, setStage] = useState<Element | null>(null)
  // The stage mounts in the same commit as the layer; it is looked up once that commit is in the page.
  useEffect(() => {
    if (!inPlace) setStage(document.querySelector('.stage'))
  }, [inPlace])
  // Before the canvas starts, so its first frame already has the page's light.
  useEffect(() => {
    if (surface) setFieldSurface(surface)
  }, [surface])
  const field = <FieldCanvas strength={strength} windowWidth={windowWidth} />
  if (inPlace) return field
  return stage ? createPortal(field, stage) : null
})

function FieldCanvas(props: { strength: number | undefined; windowWidth: number | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { strength, windowWidth } = props
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    return startFieldCanvas(element, { strength, windowWidth })
  }, [strength, windowWidth])
  return (
    <div className="app-bg-field" aria-hidden>
      <canvas ref={canvas} className="app-bg__field" />
    </div>
  )
}
