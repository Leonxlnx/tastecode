/** Runs `look` for each, a few at a time, in their order. */
export async function eachFew<T, R>(all: readonly T[], few: number, look: (one: T) => Promise<R>) {
  const found: R[] = Array(all.length) as R[]
  let at = 0
  const run = async () => {
    while (at < all.length) {
      const index = at++
      found[index] = await look(all[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(few, all.length) }, run))
  return found
}
