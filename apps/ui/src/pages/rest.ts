/**
 * Which chat tabs give their column back while they wait (ChatView's `resting`). The tab in
 * front and the tab just left stay whole, so going back and forth between two tabs is as it
 * was; a tab further back keeps its page (title, chat box, find, its place) but not the rows
 * of its column, which held most of a long chat's memory and made every switch restyle them.
 */
type Tab = { id: string }

/** Tabs kept whole: the one in front and the one just left. */
export const WARM_TABS = 2

/** The tabs in the order they were last in front, `on` first; closed tabs are dropped. */
export function recentFirst(recent: readonly string[], on: string, tabs: readonly Tab[]): string[] {
  return [on, ...recent.filter((id) => id !== on && tabs.some((tab) => tab.id === id))]
}

/** Whether a tab rests: it was last in front before the warm ones (or never, yet drawn). */
export function rests(recent: readonly string[], id: string): boolean {
  const at = recent.indexOf(id)
  return at < 0 || at >= WARM_TABS
}
