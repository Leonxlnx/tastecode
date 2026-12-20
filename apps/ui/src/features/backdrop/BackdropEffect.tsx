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
  // Drift moves the picture under it; a fine still grain over it keeps its gradients from shimmering.
  if (effect === 'drift') return <Grain amount={24} />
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

/** One cell, in DEVICE pixels: the same pitch at every zoom, drawn at an exact multiple. */
const CELL_DEVICE = 3

/** Bayer 8 x 8 thresholds in 0..1: the ordered dither of Sable's field. */
const BAYER8 = (() => {
  const out: number[] = []

  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      let v = 0
      let xi = x
      let yi = y
      for (let bit = 0; bit < 3; bit++) {
        v = (v << 2) | (((xi & 1) ^ (yi & 1)) << 1) | (yi & 1)
        xi >>= 1
        yi >>= 1
      }
      out.push((v + 0.5) / 64)
    }
  return out
})()

/**
 * Redraws `pixels` as a dither of the picture in a palette of its own colours: `colours` levels
 * evenly spaced from the picture's darkest to its lightest tone, each level the mean colour of the
 * picture's cells near it, and ONE ordered threshold across all tones, so the whole frame is the
 * dither and dots grade smoothly from shadow to light, the rim and the glow included.
 */
export function ditherPixels(pixels: Uint8ClampedArray, cols: number, colours = 5): void {
  const count = pixels.length / 4
  const lum = new Float32Array(count)
  let lo = 255
  let hi = 0
  for (let i = 0; i < count; i++) {
    const l = 0.2126 * pixels[i * 4]! + 0.7152 * pixels[i * 4 + 1]! + 0.0722 * pixels[i * 4 + 2]!
    lum[i] = l
    if (l < lo) lo = l
    if (l > hi) hi = l
  }
  const span = Math.max(1, hi - lo)
  const levels = Math.max(2, colours)
  const sum = Array.from({ length: levels }, () => [0, 0, 0, 0])
  for (let i = 0; i < count; i++) {
    const k = Math.round(((lum[i]! - lo) / span) * (levels - 1))
    const bin = sum[k]!
    for (let c = 0; c < 3; c++) bin[c]! += pixels[i * 4 + c]!
    bin[3]! += 1
  }
  // A level no cell falls near takes the mean of its neighbours' colours.
  const palette = sum.map((bin) => (bin[3]! ? bin.slice(0, 3).map((v) => v / bin[3]!) : null))
  for (let k = 0; k < levels; k++)
    if (!palette[k]) palette[k] = palette[k - 1] ?? palette.find((p) => p) ?? [0, 0, 0]
  for (let i = 0; i < count; i++) {
    const t = ((lum[i]! - lo) / span) * (levels - 1)
    const x = i % cols
    const y = Math.floor(i / cols)
    const k = Math.min(levels - 1, Math.floor(t + BAYER8[(y % 8) * 8 + (x % 8)]!))
    const rgb = palette[k]!
    for (let c = 0; c < 3; c++) pixels[i * 4 + c] = rgb[c]!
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
      const cell = CELL_DEVICE
      // The canvas is exactly the page's size in device pixels and shown at that size: never
      // scaled by CSS, so every cell is CELL_DEVICE whole device pixels at 125 %, 137.5 % or 156 %.
      const width = Math.max(1, Math.round(rect.width * dpr))
      const height = Math.max(1, Math.round(rect.height * dpr))
      const cols = Math.ceil(width / cell)
      const rows = Math.ceil(height / cell)
      const small = document.createElement('canvas')
      small.width = cols
      small.height = rows
      const sc = small.getContext('2d', { willReadFrequently: true })
      const context = canvas.getContext('2d')
      if (!sc || !context) return
      sc.imageSmoothingQuality = 'high'
      if (fit === 'stretch') sc.drawImage(picture, 0, 0, cols, rows)
      else {
        const scale = Math.max(cols / picture.naturalWidth, rows / picture.naturalHeight)
        const w = picture.naturalWidth * scale
        const h = picture.naturalHeight * scale
        sc.drawImage(picture, (cols - w) / 2, (rows - h) / 2, w, h)
      }
      const image = sc.getImageData(0, 0, cols, rows)
      ditherPixels(image.data, cols, 3 + Math.round(((100 - amount) / 100) * 5))
      sc.putImageData(image, 0, 0)
      canvas.width = width
      canvas.height = height
      canvas.style.width = `${width / dpr}px`
      canvas.style.height = `${height / dpr}px`
      context.imageSmoothingEnabled = false
      context.drawImage(small, 0, 0, cols * cell, rows * cell)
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
  }, [src, fit, amount])
  return (
    <div
      className="yl-backdrop yl-backdrop--dither"
      data-base={fit === 'stretch' ? 'gradient' : 'picture'}
      style={{ '--yl-fx': 1, '--yl-pic-show': look.amount / 100 } as CSSProperties}
      aria-hidden
    >
      <canvas ref={ref} />
    </div>
  )
}
