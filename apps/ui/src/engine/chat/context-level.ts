/** How full a chat's context is, in the three steps the chat box shows. */
export type ContextLevel = 'fine' | 'filling' | 'full'

/** From here on the context reads as getting full. */
export const FILLING_AT = 50
/** From here on it reads as nearly full: the share the Info pane and the status band mark. */
export const FULL_AT = 80

export const LEVEL_WORDS: Record<ContextLevel, string> = {
  fine: 'Fine',
  filling: 'Getting full',
  full: 'Nearly full',
}

/** The share of the window in use, whole percent, 0-100. */
export function contextShare(context: { used: number; max: number }): number {
  if (!(context.max > 0)) return 0
  return Math.min(100, Math.max(0, Math.round((context.used / context.max) * 100)))
}

export function contextLevel(share: number): ContextLevel {
  return share >= FULL_AT ? 'full' : share >= FILLING_AT ? 'filling' : 'fine'
}

/** Token counts the way the chat writes them elsewhere: 950, 12k, 1.2M. */
export function tokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/** The line a compaction leaves in the chat, with the agent's own figures. */
export function compactedText(before: number, after: number): string {
  return `Compacted · context ${tokens(before)} → ${tokens(after)}`
}
