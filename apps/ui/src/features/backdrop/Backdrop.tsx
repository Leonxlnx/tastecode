import { parseColour } from '@harness/themes'
import { themeColours, useCurrentTheme, useShownLook } from '../themes'
import { backdropCell, DIRECTIONAL, useBackdrop, type BackdropConfig } from './config'
import { DitherField } from './DitherField'

/**
 * The backdrop as set in Settings › Appearance (`config.ts`), for one surface. It maps the config
 * onto a `DitherField`; changes reach the running field as messages. Nothing is mounted (no
 * canvas, no worker) while it is off, a picture, or its amount is 0.
 *
 * - home: the New chat page, the whole card.
 * - preview: the field inside Settings' miniature (`config` overrides the stored one).
 * - swatch: a preset's tiny still frame.
 *
 * Ported from Sable (`src/art/Backdrop.tsx`, commit e21dba1c1): its home surface, preview and
 * swatch, without the session band, images and the per-agent palettes.
 */

/** The amount at which the page looks as Sable's home did before its config existed. */
const REFERENCE_AMOUNT = 60

/**
 * Strength → the field's gain (input light) and opacity (output). Low amounts both fade and thin
 * out, so a subtle setting stays a sparse dither over the card instead of a faint wash of colour.
 */
export function strength(a: number) {
  const k = a / REFERENCE_AMOUNT
  return {
    gain: a <= REFERENCE_AMOUNT ? 0.45 + 0.55 * k : 1 + ((a - REFERENCE_AMOUNT) / 40) * 0.6,
    opacity: Math.min(1, 0.15 + 0.85 * k),
  }
}

/** The hue and strength of a colour, as the field's own custom palette takes them. */
function hueOf(colour: string) {
  const { r, g, b } = parseColour(colour) ?? { r: 0, g: 0, b: 0 }
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)]
  const d = most - least
  const light = (most + least) / 2
  if (d < 0.02) return { hue: 0, sat: 0 }
  const turn = most === r ? ((g - b) / d + 6) % 6 : most === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { hue: turn * 60, sat: Math.min(0.85, d / (1 - Math.abs(2 * light - 1))) }
}

interface Props {
  /** `chat`: still, behind the messages (home.tsx's ChatBackdrop). */
  surface: 'home' | 'chat' | 'preview' | 'swatch'
  /** Preview and swatch: draw this instead of the stored config. */
  config?: BackdropConfig
}

export function Backdrop({ surface, config }: Props) {
  const stored = useBackdrop()
  const cfg = config ?? stored
  const look = useShownLook()
  // Another theme, or an edit of this one, has another accent.
  useCurrentTheme()
  const swatch = surface === 'swatch'
  // A swatch is tiny: it shows its preset a little louder so a spot or a low amount still reads.
  const amount = swatch ? Math.min(100, Math.max(cfg.amount * 1.5, cfg.amount + 12)) : cfg.amount
  if (cfg.source !== 'pattern' || amount <= 0) return null
  // The app's own look has none, and keeps the colour its patterns always had: the logo's.
  const themes = cfg.colour === 'theme' ? themeColours(look)?.accent : undefined
  const accent = themes === undefined ? undefined : hueOf(themes)
  const custom = cfg.colour === 'custom'
  // The swatch is a miniature: cells shrink with it so it reads as the whole page.
  const cell = swatch
    ? Math.max(2, Math.round(backdropCell(cfg.detail) * 0.5))
    : backdropCell(cfg.detail)
  const { gain, opacity } = strength(amount)
  return (
    <DitherField
      texture={cfg.style}
      cell={cell}
      still={swatch || surface === 'chat' || cfg.still || cfg.speed === 0}
      pointer={cfg.react && !cfg.still && !swatch && surface !== 'chat'}
      hue={accent?.hue ?? (custom ? cfg.hue : undefined)}
      sat={accent?.sat ?? (custom ? cfg.saturation / 100 : undefined)}
      variant={cfg.pattern}
      palette={accent ? 'custom' : cfg.colour === 'theme' ? 'ember' : cfg.colour}
      full
      gain={gain}
      opacity={opacity}
      speed={cfg.speed / 50}
      spot={[cfg.focus.x, cfg.focus.y, cfg.reach / 100]}
      angle={DIRECTIONAL.includes(cfg.pattern) ? cfg.angle : undefined}
    />
  )
}
