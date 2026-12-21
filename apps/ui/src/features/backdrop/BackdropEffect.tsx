import { useEffect, useRef, type CSSProperties } from 'react'
import type { BackdropEffect as Effect } from './config'
import { BLUE_NOISE } from './bluenoise'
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
  /** What lies under it: the gradient's still ('stretch', kept as the name) or a person's picture. Both cover the page. */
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

/** The blue-noise threshold tile (64 x 64, 0..1), decoded once. */
let noise: Float32Array | null = null
function blueNoise(): Float32Array {
  if (noise) return noise
  const bytes = atob(BLUE_NOISE)
  noise = Float32Array.from(bytes, (ch) => (ch.charCodeAt(0) + 0.5) / 256)
  return noise
}

const toLin = (v: number) => {
  const x = v / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}
const toByte = (x: number) =>
  255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.max(0, x) ** (1 / 2.4) - 0.055)
function oklab(r: number, g: number, b: number): [number, number, number] {
  const [lr, lg, lb] = [toLin(r), toLin(g), toLin(b)]
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
function rgb(L: number, A: number, B: number): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((x) => Math.min(255, Math.max(0, toByte(x)))) as [number, number, number]
}

/** Levels the picture's lightness is posterised to. */
const LEVELS = 4
/** Half the width of the band between two levels where dots appear (in level steps). */
const BAND = 0.2
/** Radius, in cells, over which a cell's colour is smoothed. */
const REGION = 6

/**
 * Redraws `pixels` as a calm dither that survives any picture: (1) tone-mapped first, its darks to
 * black and its light capped at `cap` (OKLab lightness) so a bright picture cannot light the window;
 * (2) smoothed and posterised to a few lightness levels, flat areas flat; dots only in a narrow band
 * between two levels, chosen by a blue-noise tile; (3) each level's colour is the
 * picture's colour smoothed around the cell, so a bright rim does not break into dots of other hues; level 0 is the
 * picture's darkest tone, with no dots.
 */
export function ditherPixels(
  pixels: Uint8ClampedArray,
  cols: number,
  cap = 0.72,
  /** The gradient: its darkest level is its own navy, in colour, not near-black. */
  keepDarks = false,
): void {
  const count = pixels.length / 4
  const rows = count / cols
  const L = new Float32Array(count)
  const A = new Float32Array(count)
  const B = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const [l, a, b] = oklab(pixels[i * 4]!, pixels[i * 4 + 1]!, pixels[i * 4 + 2]!)
    L[i] = l
    A[i] = a
    B[i] = b
  }
  // Tone map: the 8th percentile to black, the 99th to the cap.
  const sorted = Float32Array.from(L).sort()
  const black = sorted[Math.floor(count * 0.08)] ?? 0
  const white = Math.max(black + 0.05, sorted[Math.floor(count * 0.99)] ?? 1)
  // Smoothed (box blur, radius 2 cells), so regions are smooth before they are posterised.
  const soft = new Float32Array(count)
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      let sum = 0
      let n = 0
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) continue
          sum += L[yy * cols + xx]!
          n += 1
        }
      soft[y * cols + x] = Math.min(1, Math.max(0, (sum / n - black) / (white - black)))
    }
  // The gradient is smooth: more levels, so its bands read as a fine colourful dither, not steps.
  const steps = (keepDarks ? 7 : LEVELS) - 1
  // The gradient's dots cover the whole step between two levels, so it reads as one fine colourful
  // grain and no contour shows; a picture keeps its narrow band.
  const band = keepDarks ? 0.5 : BAND
  const tile = blueNoise()
  const level = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    const t = soft[i]! * steps
    const k = Math.floor(t)
    const f = t - k
    let pick = k
    if (f > 0.5 + band) pick = k + 1
    else if (f > 0.5 - band) {
      const x = i % cols
      const y = Math.floor(i / cols)
      pick = (f - (0.5 - band)) / (2 * band) > tile[(y % 64) * 64 + (x % 64)]! ? k + 1 : k
    }
    level[i] = Math.min(steps, pick)
  }
  // Each cell's colour: its level's lightness with the picture's colour smoothed over its
  // neighbourhood (a wide box blur of a and b), so a bright rim does not break into dots of other
  // hues and no region edge shows.
  const blur = (src: Float32Array, radius: number) => {
    const tmp = new Float32Array(count)
    const out = new Float32Array(count)
    for (let y = 0; y < rows; y++) {
      let sum = 0
      for (let x = -radius; x <= radius; x++)
        sum += src[y * cols + Math.min(cols - 1, Math.max(0, x))]!
      for (let x = 0; x < cols; x++) {
        tmp[y * cols + x] = sum / (2 * radius + 1)
        sum +=
          src[y * cols + Math.min(cols - 1, x + radius + 1)]! -
          src[y * cols + Math.max(0, x - radius)]!
      }
    }
    for (let x = 0; x < cols; x++) {
      let sum = 0
      for (let y = -radius; y <= radius; y++)
        sum += tmp[Math.min(rows - 1, Math.max(0, y)) * cols + x]!
      for (let y = 0; y < rows; y++) {
        out[y * cols + x] = sum / (2 * radius + 1)
        sum +=
          tmp[Math.min(rows - 1, y + radius + 1) * cols + x]! -
          tmp[Math.max(0, y - radius) * cols + x]!
      }
    }
    return out
  }
  const sa = blur(A, REGION)
  const sb = blur(B, REGION)
  for (let i = 0; i < count; i++) {
    const k = level[i]!
    const floor = keepDarks ? Math.max(0.08, black) : 0.08
    const lightness = floor + (k / steps) * (cap - floor)
    // The darkest level carries less colour, so the darks stay deep instead of tinted (a picture).
    const chroma = k === 0 && !keepDarks ? 0.35 : 1
    const out = rgb(lightness, sa[i]! * chroma, sb[i]! * chroma)
    pixels[i * 4] = out[0]
    pixels[i * 4 + 1] = out[1]
    pixels[i * 4 + 2] = out[2]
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
      {
        const scale = Math.max(cols / picture.naturalWidth, rows / picture.naturalHeight)
        const w = picture.naturalWidth * scale
        const h = picture.naturalHeight * scale
        sc.drawImage(picture, (cols - w) / 2, (rows - h) / 2, w, h)
      }
      const image = sc.getImageData(0, 0, cols, rows)
      ditherPixels(
        image.data,
        cols,
        fit === 'stretch' ? 0.8 : 0.42 + 0.3 * (look.amount / 100),
        fit === 'stretch',
      )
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
  }, [src, fit, look.amount])
  return (
    <div
      className="yl-backdrop yl-backdrop--dither"
      data-base={fit === 'stretch' ? 'gradient' : 'picture'}
      style={
        { '--yl-fx': Math.min(1, amount / 50), '--yl-pic-show': look.amount / 100 } as CSSProperties
      }
      aria-hidden
    >
      <canvas ref={ref} />
    </div>
  )
}
