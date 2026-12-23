import { createContext, type CSSProperties } from 'react'

const compact = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, notation: 'compact' })
const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

export const number = (n: number, unit = '') => {
  const big = Math.abs(n) >= 10_000
  const shown = big ? compact.format(n) : plain.format(n)
  if (!unit) return shown
  return !big && /^[%a-zµ]/i.test(unit) && unit.length <= 3 ? `${shown}${unit}` : `${shown} ${unit}`
}

export const words = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(words).filter(Boolean).join(', ')
  if (typeof value === 'object') return Object.values(value).map(words).filter(Boolean).join(', ')
  return String(value)
}

export const toNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  const n = Number(value.trim().replace(/[\s_]/g, ''))
  return Number.isFinite(n) ? n : null
}

export const lookup = (map: Record<string, string>, key: unknown) => {
  const at = words(key).trim().toLowerCase()
  return Object.hasOwn(map, at) ? map[at] : undefined
}

export const lag = (i: number, step: number): CSSProperties =>
  ({ '--yl-vis-i': Math.min(i, 24), '--yl-vis-step': `${step}ms` }) as CSSProperties

export const pairs = (items: unknown) =>
  (Array.isArray(items) ? items : []).flatMap((item): [string, number][] => {
    if (!Array.isArray(item)) return []
    const n = toNumber(item[1])
    return n === null ? [] : [[words(item[0]), n]]
  })

export const list = <T>(items: unknown, most: number) =>
  (Array.isArray(items) ? (items as T[]) : []).slice(0, most)

export const beyond = (items: unknown, most: number) =>
  Array.isArray(items) ? Math.max(0, items.length - most) : 0

export const SHADES = [1, 0.62, 0.4, 0.24, 0.14, 0.08]

export const shade = (i: number) =>
  ({ '--yl-vis-shade': SHADES[i % SHADES.length] }) as CSSProperties

/** What a visual says for you. `formReply`: it holds the labels of the agent's form too. */
export type VisualReply = { text: string; formReply?: true }

export const reply = (from: Element, detail: VisualReply) =>
  from.dispatchEvent(new CustomEvent('yl-visual-reply', { detail, bubbles: true }))

export const VisualAnswer = createContext<string | undefined>(undefined)
