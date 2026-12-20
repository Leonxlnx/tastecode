import { useEffect, useRef, type CSSProperties } from 'react'
import type { BackdropEffect as Effect } from './config'
import { usePictureLook } from './picture'

/**
 * The layer over the gradient or the person's picture, under the page: Grain (a still film grain)
 * or Dither (the picture itself redrawn once as a colourful ordered dither in its own colours).
 * Drift is not a layer: the picture under it moves (GradientBackdrop, PictureBackdrop). Both
 * layers are drawn once, and again only when the page changes size; nothing runs at rest.
 */
export function BackdropEffect({
  effect,
  amount,
  src,
  fit,
}: {
  effect: Effect
  amount: number
  /** The picture under the layer, for Dither. */
  src: string | null
  /** How the picture under it is drawn: stretched (the gradient) or covering (a picture). */
  fit: 'stretch' | 'cover'
}) {
  if (amount <= 0) return null
  if (effect === 'grain') return <Grain amount={amount} />
  if (effect === 'dither' && src) return <Dither amount={amount} src={src} fit={fit} />
  return null
}

// ── grain ──

let grainUrl: Promise<string> | null = null
/** One 256 px tile of grey noise, made once per session. */
function grainTile(): Promise<string> {
  return (grainUrl ??= new Promise((resolve) => {
    const size = 256
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) return resolve('')
    const image = context.createImageData(size, size)
    for (let i = 0; i < size * size; i++) {
      const v = Math.round(128 + (Math.random() + Math.random() - 1) * 127)
      image.data[i * 4] = v
      image.data[i * 4 + 1] = v
      image.data[i * 4 + 2] = v
      image.data[i * 4 + 3] = 255
    }
    context.putImageData(image, 0, 0)
    canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : ''))
  }))
}

function Grain({ amount }: { amount: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    void grainTile().then((url) => {
      const el = ref.current
      if (!live || !el || !url) return
      el.style.backgroundImage = `url(${url})`
      el.dataset['ready'] = 'true'
    })
    return () => {
      live = false
    }
  }, [])
  return (
    <div
      ref={ref}
      className="yl-backdrop yl-backdrop--grain"
      style={{ '--yl-fx': (amount / 100) * 0.5 } as CSSProperties}
      aria-hidden
    />
  )
}

// ── dither ──

/** Bayer 4 x 4, as thresholds in -0.5..0.5. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (v) => (v + 0.5) / 16 - 0.5,
)
/** Steps per channel: enough that the page's dark middle stays dark (text keeps its contrast). */
const LEVELS = 8
/** One cell, in CSS px; drawn in whole device pixels so no zoom shows moire. */
const CELL = 3

/** Redraws `pixels` as an ordered dither, each channel to LEVELS steps. */
export function ditherPixels(pixels: Uint8ClampedArray, cols: number): void {
  const step = 255 / (LEVELS - 1)
  for (let i = 0; i < pixels.length / 4; i++) {
    const x = i % cols
    const y = Math.floor(i / cols)
    const t = BAYER[(y % 4) * 4 + (x % 4)]!
    for (let c = 0; c < 3; c++) {
      const v = pixels[i * 4 + c]! / step + t
      pixels[i * 4 + c] = Math.min(LEVELS - 1, Math.max(0, Math.round(v))) * step
    }
    pixels[i * 4 + 3] = 255
  }
}

function Dither({ amount, src, fit }: { amount: number; src: string; fit: 'stretch' | 'cover' }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const look = usePictureLook()
  useEffect(() => {
    const canvas = ref.current
    const box = canvas?.parentElement
    if (!canvas || !box) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const picture = new Image()
    picture.decoding = 'async'
    const draw = () => {
      if (!live || !picture.naturalWidth) return
      const rect = box.getBoundingClientRect()
      const dpr = devicePixelRatio || 1
      const cell = Math.max(2, Math.round(CELL * dpr))
      const cols = Math.max(1, Math.ceil((rect.width * dpr) / cell))
      const rows = Math.max(1, Math.ceil((rect.height * dpr) / cell))
      canvas.width = cols
      canvas.height = rows
      canvas.style.width = `${(cols * cell) / dpr}px`
      canvas.style.height = `${(rows * cell) / dpr}px`
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return
      context.imageSmoothingQuality = 'high'
      if (fit === 'stretch') context.drawImage(picture, 0, 0, cols, rows)
      else {
        const scale = Math.max(cols / picture.naturalWidth, rows / picture.naturalHeight)
        const w = picture.naturalWidth * scale
        const h = picture.naturalHeight * scale
        context.drawImage(picture, (cols - w) / 2, (rows - h) / 2, w, h)
      }
      const image = context.getImageData(0, 0, cols, rows)
      ditherPixels(image.data, cols)
      context.putImageData(image, 0, 0)
      box.dataset['ready'] = 'true'
    }
    picture.onload = draw
    picture.src = src
    const resized = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(draw, 150)
    })
    resized.observe(box)
    return () => {
      live = false
      clearTimeout(timer)
      resized.disconnect()
    }
  }, [src, fit])
  return (
    <div
      className="yl-backdrop yl-backdrop--dither"
      data-base={fit === 'stretch' ? 'gradient' : 'picture'}
      style={{ '--yl-fx': amount / 100, '--yl-pic-show': look.amount / 100 } as CSSProperties}
      aria-hidden
    >
      <canvas ref={ref} />
    </div>
  )
}
