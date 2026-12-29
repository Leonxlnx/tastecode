import { createContext, type CSSProperties } from 'react'

export { lookup, number, pairs, toNumber, words } from './visualWords'

export const lag = (i: number, step: number): CSSProperties =>
  ({ '--yl-vis-i': Math.min(i, 24), '--yl-vis-step': `${step}ms` }) as CSSProperties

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
