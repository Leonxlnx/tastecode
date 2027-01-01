/**
 * An agent's logo made of dots, lit from its left as far as `done` goes (0 to 1) and softer from
 * there on. Drawn once: how far it is lit is a mask of the stylesheet's (logo-dots.css), so time
 * that passes draws nothing again. The logo is the one the app shows everywhere, in the colours it
 * has on the ground it stands on (`.yl-logo`, desktop.css).
 */
import { useEffect, useRef, type CSSProperties } from 'react'
import { logoLook } from '../../logo-tones'
import { onLook } from '../../theme'
import '../../styles/features/logo-dots.css'

/** Its side on the page, and how many dots that is. */
const SIDE = 120
const DOTS = 24
/** A dot's radius, as a share of the room it has. */
const RADIUS = 0.36

export type LogoPicture = {
  src: string
  /** A shape without a colour of its own: it takes the text's. */
  ink: string | undefined
  /** Drawn in black, for a dark ground turned white. */
  turned: boolean
}

const addressIn = (value: string) =>
  /^url\("(.*)"\)$/s.exec(value.trim())?.[1]?.replace(/\\(.)/gs, '$1')

/** What the stylesheet draws for a logo just now. */
export function pictureOf(style: {
  backgroundImage: string
  maskImage: string
  color: string
  filter: string
}): LogoPicture | undefined {
  const turned = style.filter.includes('invert')
  const own = addressIn(style.backgroundImage)
  if (own) return { src: own, ink: undefined, turned }
  const shape = addressIn(style.maskImage)
  return shape ? { src: shape, ink: style.color, turned } : undefined
}

function sheet() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = DOTS
  return canvas.getContext('2d')
}

/**
 * The logo as small as it has dots, each pixel then one dot. Nothing is read back: the app's page is
 * a file, and a canvas with a picture from another file on it can be shown but not read.
 */
function draw(canvas: HTMLCanvasElement, image: HTMLImageElement, { ink, turned }: LogoPicture) {
  const dots = sheet()
  const shape = sheet()
  const page = canvas.getContext('2d')
  if (!dots || !shape || !page) return
  const [w, h] = [image.naturalWidth || 1, image.naturalHeight || 1]
  const fit = DOTS / Math.max(w, h)
  const at = [(DOTS - w * fit) / 2, (DOTS - h * fit) / 2, w * fit, h * fit] as const
  dots.imageSmoothingQuality = shape.imageSmoothingQuality = 'high'
  if (turned) dots.filter = 'invert(1)'
  // Over itself, so a dot only part of the logo is on has all of its colour.
  for (let times = 0; times < 4; times++) dots.drawImage(image, ...at)
  // And whether a dot is there is nearly yes or no: what is faint falls away (its share to the
  // fourth), the rest comes up (sixteen times over itself).
  shape.drawImage(image, ...at)
  shape.globalCompositeOperation = 'destination-in'
  for (let times = 0; times < 2; times++) shape.drawImage(shape.canvas, 0, 0)
  shape.globalCompositeOperation = 'source-over'
  for (let times = 0; times < 4; times++) shape.drawImage(shape.canvas, 0, 0)
  dots.filter = 'none'
  dots.globalCompositeOperation = 'destination-in'
  dots.drawImage(shape.canvas, 0, 0)
  if (ink) {
    dots.globalCompositeOperation = 'source-in'
    dots.fillStyle = ink
    dots.fillRect(0, 0, DOTS, DOTS)
  }
  const side = Math.round(SIDE * (window.devicePixelRatio || 1))
  canvas.width = canvas.height = side
  page.imageSmoothingEnabled = false
  page.drawImage(dots.canvas, 0, 0, side, side)
  const room = side / DOTS
  page.beginPath()
  for (let y = 0; y < DOTS; y++)
    for (let x = 0; x < DOTS; x++) {
      const [cx, cy] = [(x + 0.5) * room, (y + 0.5) * room]
      page.moveTo(cx + room * RADIUS, cy)
      page.arc(cx, cy, room * RADIUS, 0, Math.PI * 2)
    }
  page.globalCompositeOperation = 'destination-in'
  page.fill()
  canvas.dataset['ready'] = ''
}

export function LogoDots({ src, done }: { src: string; done: number }) {
  const look = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let image: HTMLImageElement | undefined
    const paint = () => {
      if (!look.current) return
      const style = getComputedStyle(look.current)
      const picture = pictureOf({
        backgroundImage: style.getPropertyValue('background-image'),
        maskImage: style.getPropertyValue('mask-image'),
        color: style.color,
        filter: style.getPropertyValue('filter'),
      })
      if (!picture) return
      const next = new Image()
      image = next
      next.onload = () => {
        if (image === next && canvas.current) draw(canvas.current, next, picture)
      }
      next.src = picture.src
    }
    paint()
    const off = onLook(paint)
    // Another screen, another zoom: as sharp there.
    let ratio = window.devicePixelRatio
    const onSize = () => {
      if (window.devicePixelRatio === ratio) return
      ratio = window.devicePixelRatio
      paint()
    }
    window.addEventListener('resize', onSize)
    return () => {
      image = undefined
      off()
      window.removeEventListener('resize', onSize)
    }
  }, [src])
  return (
    <span className="f-logodots" aria-hidden>
      <span ref={look} className="yl-logo" {...logoLook(src)} hidden />
      <canvas
        ref={canvas}
        style={
          {
            '--done': `${Math.round(Math.min(1, Math.max(0, done)) * 1000) / 10}%`,
          } as CSSProperties
        }
      />
    </span>
  )
}
