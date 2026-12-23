/**
 * New chat's colours as the page has them now, read from the custom properties a theme sets
 * (styles/features/home.css): `--home-1` to `--home-5`, `--home-light`, the size of the dither's cells
 * (`--home-grain`) and the page's ground.
 */
import { useSyncExternalStore } from 'react'
import { onLook, shownLook } from '../../theme'
import { isFirm, type HomeColours, type Rgb } from './palette'

/** What the page has where no custom property can be read (a test, a page without its styles). */
const FALLBACK: Record<'dark' | 'light', HomeColours> = {
  dark: {
    ground: [16, 16, 17],
    bands: [
      [229, 87, 176],
      [168, 84, 220],
      [118, 96, 230],
      [90, 98, 220],
      [74, 92, 196],
    ],
    light: [255, 240, 250],
  },
  light: {
    ground: [255, 255, 255],
    bands: [
      [221, 63, 156],
      [160, 68, 220],
      [106, 75, 224],
      [63, 102, 226],
      [47, 120, 216],
    ],
    light: [90, 20, 80],
  },
}

let probe: CanvasRenderingContext2D | null | undefined

/** Any CSS colour as sRGB: hex by reading it, the rest by painting one pixel with it. */
export function parseColour(text: string): Rgb | null {
  const value = text.trim()
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)?.[1]
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as unknown as Rgb
  }
  if (!value) return null
  if (probe === undefined) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    probe = canvas.getContext('2d', { willReadFrequently: true })
  }
  if (!probe) return null
  // A colour the canvas does not know leaves the last one: two starts tell them apart.
  probe.fillStyle = '#000'
  probe.fillStyle = value
  const first = probe.fillStyle
  probe.fillStyle = '#fff'
  probe.fillStyle = value
  if (probe.fillStyle !== first) return null
  probe.clearRect(0, 0, 1, 1)
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
  return [r!, g!, b!]
}

/** The colours as they are on an element. */
function coloursAt(el: Element): HomeColours {
  const none = FALLBACK[shownLook()]
  const style = getComputedStyle(el)
  const colour = (name: string) => parseColour(style.getPropertyValue(name))
  const ground = colour('--nd-main-bg') ?? none.ground
  return {
    ground,
    bands: none.bands.map((own, i) => colour(`--home-${i + 1}`) ?? own),
    light: colour('--home-light') ?? none.light,
    grain: parseFloat(style.getPropertyValue('--home-grain')) || 1,
    firm: isFirm(colour('--nd-text') ?? none.light, ground),
  }
}

// The page's ground is set on `.nd`, the others on the root; both are read where they end up.
const read = () => coloursAt(document.querySelector('.nd') ?? document.documentElement)

let current: HomeColours | null = null
let key = ''
const listeners = new Set<() => void>()

/** Reads them again, and tells the page only when one of them changed. */
function refresh() {
  const next = read()
  const nextKey = JSON.stringify(next)
  if (nextKey === key) return
  key = nextKey
  current = next
  for (const listener of listeners) listener()
}

let stop: (() => void) | null = null

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!stop) {
    // The theme and its sheet: both are said on the root.
    const watch = new MutationObserver(refresh)
    watch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-backdrop', 'style', 'class'],
    })
    const offLook = onLook(refresh)
    stop = () => {
      watch.disconnect()
      offLook()
    }
    if (current) refresh()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    stop?.()
    stop = null
  }
}

function snapshot(): HomeColours {
  if (!current) {
    current = read()
    key = JSON.stringify(current)
  }
  return current
}

export const useHomeColours = () => useSyncExternalStore(subscribe, snapshot)
