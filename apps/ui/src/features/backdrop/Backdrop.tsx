import { backdropCell, DIRECTIONAL, useBackdrop, type BackdropConfig } from './config'
import { DitherField } from './DitherField'

/**
 * The backdrop as set in Settings › Appearance (`config.ts`), for one surface. It maps the config
 * onto a `DitherField`; changes reach the running field as messages. Nothing is mounted (no
 * canvas, no worker) while it is off or its amount is 0.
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

/** The amount at which the band behind a chat looks as Sable's did before its config existed. */
const CHAT_REFERENCE = 30

interface Props {
  surface: 'home' | 'preview' | 'swatch' | 'chat'
  /** Chat: the agent is working, so the band is lit and drifts quicker. */
  working?: boolean
  /** Preview and swatch: draw this instead of the stored config. */
  config?: BackdropConfig
}

export function Backdrop({ surface, config, working = false }: Props) {
  const stored = useBackdrop()
  const cfg = config ?? stored
  const swatch = surface === 'swatch'
  // A swatch is tiny: it shows its preset a little louder so a spot or a low amount still reads.
  const chat = surface === 'chat'
  const amount = chat
    ? cfg.chatAmount
    : swatch
      ? Math.min(100, Math.max(cfg.amount * 1.5, cfg.amount + 12))
      : cfg.amount
  if (cfg.source === 'off' || amount <= 0) return null
  const custom = cfg.colour === 'custom'
  if (chat) {
    // Sable's session band: a thin arc of light rising from under the chat box, lit while the agent works.
    const k = amount / CHAT_REFERENCE
    const base = working ? 0.7 : 0.72
    return (
      <DitherField
        texture={cfg.style}
        cell={backdropCell(cfg.detail)}
        still={cfg.speed === 0}
        pointer={cfg.react}
        hue={custom ? cfg.hue : undefined}
        sat={custom ? cfg.saturation / 100 : undefined}
        variant="streaks"
        palette={cfg.colour}
        focus={[0.5, 1.15]}
        gain={base * (k <= 1 ? 1 : 1 + ((amount - CHAT_REFERENCE) / 70) * 0.6)}
        speed={(working ? 2.2 : 0.35) * (cfg.speed / 30)}
        opacity={working ? Math.min(0.85, 0.44 + 0.27 * k) : Math.min(0.7, 0.3 + 0.2 * k)}
      />
    )
  }
  // The swatch is a miniature: cells shrink with it so it reads as the whole page.
  const cell = swatch
    ? Math.max(2, Math.round(backdropCell(cfg.detail) * 0.5))
    : backdropCell(cfg.detail)
  const { gain, opacity } = strength(amount)
  return (
    <DitherField
      texture={cfg.style}
      cell={cell}
      still={swatch || cfg.speed === 0}
      pointer={cfg.react && !swatch}
      hue={custom ? cfg.hue : undefined}
      sat={custom ? cfg.saturation / 100 : undefined}
      variant={cfg.pattern}
      palette={cfg.colour}
      full
      gain={gain}
      opacity={opacity}
      speed={cfg.speed / 50}
      spot={[cfg.focus.x, cfg.focus.y, cfg.reach / 100]}
      angle={DIRECTIONAL.includes(cfg.pattern) ? cfg.angle : undefined}
    />
  )
}
