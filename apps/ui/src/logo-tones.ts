/**
 * Each agent's mark in a quiet tone of its own instead of plain text grey: a little of its
 * maker's colour mixed into the text colour (`--yl-tone-mix`, desktop.css), so a mark reads as
 * its agent at a glance and still sits with the type around it in dark and light. Keyed by the
 * bundled mark's address, so every place that draws one (ProviderLogo and the chat box's own
 * marks) gets the same tone without knowing which agent it is. A mark the app does not bundle
 * (one an agent sent, a custom harness) keeps the text colour.
 */
import antigravityLogo from './assets/providers/antigravity-mono.png'
import claudeLogo from './assets/providers/claude-mono.png'
import cursorLogo from './assets/providers/cursor.png'
import devinLogo from './assets/providers/devin.png'
import grokLogo from './assets/providers/grok.png'
import openaiLogo from './assets/providers/openai.png'
import opencodeLogo from './assets/providers/opencode.png'

const TONES = new Map<string, string>([
  [claudeLogo, 'anthropic'],
  [openaiLogo, 'openai'],
  [grokLogo, 'grok'],
  [cursorLogo, 'cursor'],
  [opencodeLogo, 'opencode'],
  [antigravityLogo, 'antigravity'],
  [devinLogo, 'devin'],
])

/** The tone a mark is drawn in (`data-tone` on `.yl-logo`), by the mark's address. */
export const toneOf = (src: string | undefined): string | undefined =>
  src ? TONES.get(src) : undefined
