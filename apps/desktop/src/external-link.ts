/**
 * An address a link in a chat may open in the user's own browser or mail app (Ctrl/⌘+click
 * on a link in the designer's interface): http, https or mailto, nothing else. Other schemes
 * (file:, custom protocol handlers) start programs or open local files, so they never pass.
 */
const ALLOWED = new Set(['http:', 'https:', 'mailto:'])

export function externalLinkUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8_192)
    throw new Error('Invalid link')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid link')
  }
  if (!ALLOWED.has(url.protocol)) throw new Error('Invalid link')
  return url.href
}
