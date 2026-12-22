/** A step of a saved chat in the order it was saved in, with its time as far as it is known. */
export type SavedMoment = {
  /** The time the chat gave it when it was first read. */
  stored?: number | undefined
  /** The time of the turn of our own it stands for. */
  own?: number | undefined
}

/**
 * When each step of a saved chat happened, for a provider that saves no times. A step keeps the
 * time it got when it was first read: worked out anew from a chat's whole life at every read,
 * all of them moved with every write. Steps between our own turns are placed between them; new
 * ones after everything known happened by the chat's last write.
 */
export function settleTimes(
  moments: readonly SavedMoment[],
  chat: { createdAt: number; updatedAt: number },
): number[] {
  // The next own turn after each step: nothing before it can have happened later.
  const limits = new Array<number>(moments.length)
  let limit = Infinity
  for (let index = moments.length - 1; index >= 0; index -= 1) {
    limit = Math.min(limit, moments[index]!.own ?? Infinity)
    limits[index] = limit
  }
  const times = new Array<number>(moments.length)
  /** The last time known, and the first step after it that has none. */
  let last: number | undefined
  let open = 0
  const fill = (until: number, next: number | undefined) => {
    const count = until - open
    for (let step = 0; step < count; step += 1) {
      const from = last ?? Math.min(chat.createdAt, next ?? Infinity)
      times[open + step] =
        next !== undefined
          ? // Before the next one, also in a log where it came first.
            Math.min(Math.floor(from + ((next - from) * (step + 1)) / (count + 1)), next - 1)
          : last !== undefined
            ? Math.max(chat.updatedAt, last)
            : Math.round(from + (Math.max(0, chat.updatedAt - from) * step) / count)
    }
  }
  moments.forEach(({ stored, own }, index) => {
    const known =
      own !== undefined
        ? Math.max(own, last ?? own)
        : stored !== undefined && stored >= (last ?? stored) && stored <= limits[index]!
          ? stored
          : undefined
    if (known === undefined) return
    fill(index, known)
    times[index] = known
    last = known
    open = index + 1
  })
  fill(moments.length, undefined)
  return times
}
