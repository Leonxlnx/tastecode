/**
 * The backdrop config: its default, the built-in presets, `normalizeBackdrop` (every stored value
 * passes through it), and where it is kept (localStorage, like the interface's other settings).
 *
 * Ported from Sable (`shared/backdrop.ts` and `BackdropConfig` in `shared/protocol.ts`, commit
 * e21dba1c1), without what TasteCode has no place for yet: an image's effect and the band behind
 * a chat's composer (`sessionAmount`). The user's own picture is `source: 'picture'` (picture.ts). Sable's "Agent" colour (each agent's own light)
 * becomes the palettes by name: shared code here never picks a look by provider.
 */
import { useSyncExternalStore } from 'react'
import type { DitherPalette } from './field'

/**
 * One of the pictures that come with the app (scenes.ts), the gradient in the logo's colours
 * (GradientBackdrop), the animation, the user's picture (picture.ts), or nothing.
 */
export type BackdropSource = 'scene' | 'gradient' | 'pattern' | 'picture' | 'off'
/** The pictures that come with the app, in the order Settings shows them. */
export const SCENE_IDS = ['clouds', 'dunes', 'horizon', 'syntax'] as const
export type SceneId = (typeof SCENE_IDS)[number]
/** How the icon's ground is framed in the page (ground.ts FRAMINGS, GradientBackdrop). */
export type GradientLook = 'logo' | 'right' | 'horizon'
export const GRADIENT_LOOKS: readonly GradientLook[] = ['logo', 'right', 'horizon']
/** The framings offered in Settings, first the default. */
export const GRADIENT_CHOICES: readonly { id: GradientLook; label: string }[] = [
  { id: 'logo', label: 'Left' },
  { id: 'right', label: 'Right' },
  { id: 'horizon', label: 'Low' },
]
/** A layer over the gradient or the picture (BackdropEffect). */
export type BackdropEffect = 'none' | 'grain' | 'dither' | 'drift'
export const BACKDROP_EFFECTS: readonly BackdropEffect[] = ['none', 'grain', 'dither', 'drift']
export type BackdropPattern = 'streaks' | 'tubes' | 'tiles' | 'aurora'
export type BackdropStyle = 'dither' | 'ascii' | 'halftone' | 'soft'
/** `theme`: in the accent of the theme on the page (Backdrop.tsx). */
export type BackdropColour =
  | 'theme'
  | Extract<DitherPalette, 'ember' | 'iris' | 'mint' | 'forest' | 'spectrum' | 'mono' | 'custom'>

export interface BackdropConfig {
  source: BackdropSource
  /** Which of the app's pictures. */
  scene: SceneId
  /** Which picture the gradient shows. */
  look: GradientLook
  /** The layer over the gradient or the picture, and its strength 0-100. */
  effect: BackdropEffect
  effectAmount: number
  /** Whatever is the background holds still (it does anyway with reduced motion). */
  still: boolean
  /** A quiet, still copy of the background behind every chat (ChatBackdrop). */
  behindChats: boolean
  pattern: BackdropPattern
  style: BackdropStyle
  /** Strength on the New chat page, 0–100 (0 draws nothing). */
  amount: number
  /** Where the light gathers, 0–1 across and down the page. */
  focus: { x: number; y: number }
  /** How far the light spreads from the focus, 0–100; 100 is the whole page evenly. */
  reach: number
  /** Cell size, 0 coarse to 100 fine. */
  detail: number
  /** 0 is completely still. */
  speed: number
  /** Direction of streaks and of the tubes' wave, degrees 0–180. */
  angle: number
  colour: BackdropColour
  /** Custom colour: hue 0–360 and saturation 0–100. */
  hue: number
  saturation: number
  /** The light leans toward the pointer and follows it. */
  react: boolean
}

/** Sable's default look, the ground every preset is made from. */
const BASE: BackdropConfig = {
  source: 'pattern',
  scene: 'clouds',
  look: 'logo',
  effect: 'none',
  effectAmount: 60,
  still: false,
  behindChats: false,
  pattern: 'streaks',
  style: 'dither',
  amount: 8,
  focus: { x: 0.62, y: 1 },
  reach: 72,
  detail: 94,
  speed: 30,
  angle: 35,
  colour: 'ember',
  hue: 28,
  saturation: 70,
  react: true,
}

const SOURCES: readonly BackdropSource[] = ['scene', 'gradient', 'pattern', 'picture', 'off']
export const BACKDROP_PATTERNS: readonly BackdropPattern[] = ['streaks', 'tubes', 'tiles', 'aurora']
export const BACKDROP_STYLES: readonly BackdropStyle[] = ['dither', 'ascii', 'halftone', 'soft']
export const BACKDROP_COLOURS: readonly BackdropColour[] = [
  'theme',
  'ember',
  'iris',
  'mint',
  'forest',
  'spectrum',
  'mono',
  'custom',
]

/** Patterns with a direction (`angle` applies). */
export const DIRECTIONAL: readonly BackdropPattern[] = ['streaks', 'tubes']

export interface BackdropPreset {
  id: string
  name: string
  config: BackdropConfig
}

const preset = (id: string, name: string, patch: Partial<BackdropConfig>): BackdropPreset => ({
  id,
  name,
  config: { ...BASE, ...patch },
})

/** The whole page evenly (the default keeps its light low on the page instead). */
const FULL = { reach: 100, focus: { x: 0.72, y: 0.78 } } as const

/** Sable's presets, as they are there. */
export const BACKDROP_PRESETS: readonly BackdropPreset[] = [
  preset('quiet', 'Quiet', { amount: 4, reach: 60, speed: 20 }),
  preset('streaks', 'Streaks', { ...FULL, amount: 22, detail: 86, speed: 40 }),
  preset('corner', 'Corner', {
    pattern: 'aurora',
    amount: 50,
    reach: 46,
    focus: { x: 1, y: 1 },
    speed: 30,
  }),
  preset('ascii', 'ASCII', { ...FULL, style: 'ascii', pattern: 'streaks', amount: 36, detail: 76 }),
  preset('halftone', 'Halftone', {
    style: 'halftone',
    pattern: 'aurora',
    amount: 44,
    reach: 64,
    focus: { x: 0.5, y: 0 },
    detail: 76,
  }),
  preset('still', 'Still', {
    pattern: 'tiles',
    amount: 34,
    speed: 0,
    reach: 72,
    focus: { x: 0.2, y: 1 },
  }),
  preset('mono', 'Mono', { ...FULL, colour: 'mono', pattern: 'tubes', amount: 30 }),
  preset('vivid', 'Vivid', { ...FULL, amount: 60, detail: 82, speed: 50 }),
]

/** The background of whoever never chose one. */
export const DEFAULT_BACKDROP: BackdropConfig = {
  ...BACKDROP_PRESETS[0]!.config,
  focus: { ...BACKDROP_PRESETS[0]!.config.focus },
  source: 'scene',
  scene: 'clouds',
}

/** The default until the app brought pictures (version 1 of what is kept). */
const FIRST_DEFAULT: BackdropConfig = { ...DEFAULT_BACKDROP, source: 'gradient' }

/** What really stands behind a page: a pattern of no strength is nothing. */
export const shownSource = ({ source, amount }: BackdropConfig): BackdropSource =>
  source === 'pattern' && amount <= 0 ? 'off' : source

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return fallback
  return n < lo ? lo : n > hi ? hi : n
}

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.find((one) => one === v) ?? fallback

/**
 * A complete, valid config from anything: numbers clamped (and rounded where they are steps),
 * unknown values replaced by the default, unknown keys dropped.
 */
export function normalizeBackdrop(input: unknown): BackdropConfig {
  const o: Record<string, unknown> =
    input && typeof input === 'object' ? { ...(input as Record<string, unknown>) } : {}
  const d = DEFAULT_BACKDROP
  const focus: Record<string, unknown> =
    o['focus'] && typeof o['focus'] === 'object'
      ? { ...(o['focus'] as Record<string, unknown>) }
      : {}
  const round = (v: unknown, lo: number, hi: number, f: number) => Math.round(clamp(v, lo, hi, f))
  const share = (v: unknown, f: number) => Math.round(clamp(v, 0, 1, f) * 1000) / 1000
  return {
    source: pick(o['source'], SOURCES, d.source),
    scene: pick(o['scene'], SCENE_IDS, d.scene),
    look: pick(o['look'], GRADIENT_LOOKS, d.look),
    effect: pick(o['effect'], BACKDROP_EFFECTS, d.effect),
    effectAmount: round(o['effectAmount'], 0, 100, d.effectAmount),
    still: typeof o['still'] === 'boolean' ? o['still'] : d.still,
    behindChats: typeof o['behindChats'] === 'boolean' ? o['behindChats'] : d.behindChats,
    pattern: pick(o['pattern'], BACKDROP_PATTERNS, d.pattern),
    style: pick(o['style'], BACKDROP_STYLES, d.style),
    amount: round(o['amount'], 0, 100, d.amount),
    focus: { x: share(focus['x'], d.focus.x), y: share(focus['y'], d.focus.y) },
    reach: round(o['reach'], 0, 100, d.reach),
    detail: round(o['detail'], 0, 100, d.detail),
    speed: round(o['speed'], 0, 100, d.speed),
    angle: round(o['angle'], 0, 180, d.angle),
    colour: pick(o['colour'], BACKDROP_COLOURS, d.colour),
    hue: round(o['hue'], 0, 360, d.hue),
    saturation: round(o['saturation'], 0, 100, d.saturation),
    react: typeof o['react'] === 'boolean' ? o['react'] : d.react,
  }
}

/** Whether two configs draw the same thing. */
export function sameBackdrop(a: BackdropConfig, b: BackdropConfig): boolean {
  for (const k of Object.keys(a) as (keyof BackdropConfig)[]) {
    if (k === 'focus') {
      if (a.focus.x !== b.focus.x || a.focus.y !== b.focus.y) return false
    } else if (a[k] !== b[k]) return false
  }
  return true
}

/** The preset a config is, if it is one exactly. The pictures are not part of a preset. */
export const presetOf = (cfg: BackdropConfig) =>
  BACKDROP_PRESETS.find((one) =>
    sameBackdrop(one.config, {
      ...cfg,
      scene: one.config.scene,
      look: one.config.look,
      effect: one.config.effect,
      effectAmount: one.config.effectAmount,
      still: one.config.still,
      behindChats: one.config.behindChats,
    }),
  )

/** Cell size in CSS px for the dither texture (detail 100 = 3px, 0 = 14px). */
export const backdropCell = (detail: number) => Math.round(3 + ((100 - detail) / 100) * 11)

// ── where it is kept ──

const KEY = 'yolren.backdrop'
/** Kept beside the config. Without one: from before the app brought pictures (FIRST_DEFAULT). */
const VERSION = 2

/**
 * What is kept, as a config. Someone who still had the first default, whether or not they moved one
 * of the two switches beside it, gets today's default and keeps the switches; every background that
 * was chosen or changed stays as it is.
 */
function readKept(kept: unknown): BackdropConfig {
  const config = normalizeBackdrop(kept)
  if (kept && typeof kept === 'object' && 'version' in kept) return config
  const { still, behindChats } = config
  return sameBackdrop(config, { ...FIRST_DEFAULT, still, behindChats })
    ? { ...DEFAULT_BACKDROP, still, behindChats }
    : config
}

function read(): BackdropConfig {
  try {
    return readKept(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return DEFAULT_BACKDROP
  }
}

let current: BackdropConfig | null = null
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

/** The backdrop as set in Settings › Appearance. */
export function backdrop(): BackdropConfig {
  return (current ??= read())
}

/** Calls `listener` whenever the backdrop changes; returns the way to stop. */
export function onBackdrop(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useBackdrop = () => useSyncExternalStore(onBackdrop, backdrop)

/** Changes part of the backdrop and keeps it. */
export function setBackdrop(patch: Partial<BackdropConfig>) {
  const next = normalizeBackdrop({ ...backdrop(), ...patch })
  if (sameBackdrop(next, backdrop())) return
  current = next
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: VERSION, ...next }))
  } catch {
    // Kept for this session only.
  }
  tell()
}

// Another window of the app changed it.
if (typeof addEventListener === 'function')
  addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    current = null
    tell()
  })
