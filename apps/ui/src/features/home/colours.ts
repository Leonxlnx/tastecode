/**
 * The colours a face can wear: one, or two that run into each other from its left to its right.
 * Named ones are home.css's, so each look of the page has its own; the person's own are hues,
 * drawn as light or as deep as the look needs them to be read.
 */

/** Ink is the page's own, sky the tint its picture names. */
export const SOLIDS = [
  { id: 'ink', label: 'Ink' },
  { id: 'sky', label: 'Background' },
  { id: 'violet', label: 'Violet' },
  { id: 'rose', label: 'Rose' },
  { id: 'amber', label: 'Amber' },
  { id: 'green', label: 'Green' },
  { id: 'teal', label: 'Teal' },
  { id: 'blue', label: 'Blue' },
] as const

/** Two of them, in the order they stand in. */
export const BLENDS = [
  { id: 'syntax', label: 'Violet to rose', from: 'violet', to: 'rose' },
  { id: 'dawn', label: 'Rose to amber', from: 'rose', to: 'amber' },
  { id: 'sea', label: 'Teal to blue', from: 'teal', to: 'blue' },
] as const

/** The person's own (`Face.hues`). */
export const OWN = { id: 'own', label: 'Your own color' } as const

export const FACE_COLOURS = [...SOLIDS, ...BLENDS, OWN]
export type FaceColour = (typeof FACE_COLOURS)[number]['id']

/** One hue, or two that run into each other, in degrees. */
export type Hues = readonly [number] | readonly [number, number]
export const FIRST_HUES: Hues = [285]

const turn = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value)
    ? ((Math.round(value) % 360) + 360) % 360
    : null

/** Whatever was kept, as hues there are. */
export function huesIn(kept: unknown): Hues {
  const [one = null, two = null] = Array.isArray(kept) ? kept.slice(0, 2).map(turn) : []
  if (one === null) return FIRST_HUES
  return two === null ? [one] : [one, two]
}

/** Deep enough on a light page, light enough on a dark one. */
export const inkOf = (hue: number) => `light-dark(oklch(0.48 0.18 ${hue}), oklch(0.82 0.12 ${hue}))`

/** Both ends of a colour, as CSS has them; the same twice where it is one. */
export function endsOf(colour: FaceColour, hues: Hues): readonly [from: string, to: string] {
  if (colour === 'own') return [inkOf(hues[0]), inkOf(hues[1] ?? hues[0])]
  const blend = BLENDS.find((one) => one.id === colour)
  if (blend) return [`var(--f-${blend.from})`, `var(--f-${blend.to})`]
  return [`var(--f-${colour})`, `var(--f-${colour})`]
}

/** The same, for whatever shows a face or a swatch (home.css). */
export function inksFor(colour: FaceColour, hues: Hues) {
  const [from, to] = endsOf(colour, hues)
  return { '--f-home-ink': from, '--f-home-ink-to': to }
}
