import type { CSSProperties } from 'react'

const compact = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, notation: 'compact' })
const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

export const number = (n: number, unit = '') => {
  const shown = Math.abs(n) >= 10_000 ? compact.format(n) : plain.format(n)
  if (!unit) return shown
  return /^[%a-zµ]/i.test(unit) && unit.length <= 3 ? `${shown}${unit}` : `${shown} ${unit}`
}

export const words = (value: unknown) => (typeof value === 'string' ? value : String(value ?? ''))

export const lag = (i: number, step: number): CSSProperties =>
  ({ '--yl-vis-i': Math.min(i, 24), '--yl-vis-step': `${step}ms` }) as CSSProperties

export const pairs = (items: unknown) =>
  (Array.isArray(items) ? items : []).filter(
    (item): item is [string, number] => Array.isArray(item) && Number.isFinite(item[1]),
  )

export const list = <T>(items: unknown, most: number) =>
  (Array.isArray(items) ? (items as T[]) : []).slice(0, most)

export const SHADES = [1, 0.62, 0.4, 0.24, 0.14, 0.08]

export const shade = (i: number) =>
  ({ '--yl-vis-shade': SHADES[i % SHADES.length] }) as CSSProperties

export const reply = (from: Element, text: string) =>
  from.dispatchEvent(new CustomEvent('yl-visual-reply', { detail: text, bubbles: true }))
