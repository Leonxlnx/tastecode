/**
 * How the thread behaves while output arrives.
 *
 * The transcript follows the natural end of its content with no blank room
 * below the latest turn: short chats stay put without scrolling, and longer
 * chats keep the newest output in view until the user scrolls away.
 *
 * Borrowed in shape from T3 Code's timeline.
 */
export type ScrollMode =
  /** Newest output stays in view. */
  | 'follow-end'
  /** The user took over. Nothing moves on its own. */
  | 'free'
  /**
   * Details the user opened pushed the end out of view. Nothing moves on its
   * own, but they never scrolled away, so there is nothing to jump back to
   * until new content arrives below.
   */
  | 'reveal-hold'

/** Distance from the bottom, in px, still counted as "at the bottom". */
const AT_BOTTOM_SLACK = 80

export function isAtBottom(el: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_SLACK
}

/**
 * Which mode a newly started turn should use.
 *
 * If the user was following the end when a turn begins, keep following it.
 * If they had scrolled away, leave them alone.
 */
export function modeForNewTurn(following: boolean): ScrollMode {
  return following ? 'follow-end' : 'free'
}

export function activeTurnAnchor(
  items: ReadonlyArray<{
    id: string
    turnId: string
    type: string
    role?: string | undefined
  }>,
  activeTurnId: string | undefined,
  liveStart = 0,
): { id: string; index: number } | undefined {
  if (!activeTurnId) return undefined

  // The active turn is always in the live tail. A confirmed optimistic prompt
  // can sit one row before the durable turn boundary, so include that row.
  // This keeps a structural stream event independent of completed history.
  const startIndex = Math.max(0, Math.min(items.length, liveStart) - 1)
  for (let index = startIndex; index < items.length; index += 1) {
    const item = items[index]
    if (item?.turnId === activeTurnId) return { id: item.id, index }
  }

  // A local send starts rendering before the provider assigns its durable
  // turn id. Track the optimistic user item by its stable submission id so
  // that local -> durable reconciliation is not mistaken for another turn.
  for (let index = items.length - 1; index >= startIndex; index -= 1) {
    const item = items[index]
    if (item?.turnId === '' && item.type === 'message' && item.role === 'user') {
      return { id: item.id, index }
    }
  }

  return undefined
}
