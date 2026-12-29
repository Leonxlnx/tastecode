/**
 * What an agent does by itself in the middle of a turn while nothing of its answer arrives: it
 * compacts the conversation, or asks its service again. An adapter tells each as one `notice`
 * item: started while it lasts, completed with how it went.
 *
 * The words are all that tells such a line from any other, in a saved chat too, so they are made
 * and read here and nowhere else. Apart from the message schemas, like `ids.ts`, so that a client
 * can import it (`@harness/contracts/waits`) without them.
 */

export const COMPACTING = 'Compacting the conversation'
const COMPACTED = 'Compacted the conversation'
const NOT_COMPACTED = 'The conversation could not be compacted'

/** How many tokens the conversation held before and holds now, as the line says them. */
export type CompactedSizes = { from: string; to: string }

/** How one compaction went, or several with nothing to see between them. */
type Compactions = {
  worked: number
  failed: number
  sizes?: CompactedSizes | undefined
  /** Why the last one failed, when none worked. */
  why?: string | undefined
}

/** The line of a compaction that worked. */
export const compactedLine = (sizes?: CompactedSizes): string =>
  lineOf({ worked: 1, failed: 0, sizes })

/** The line of one that did not. */
export const notCompactedLine = (why?: string): string => lineOf({ worked: 0, failed: 1, why })

/** The line of a service that was asked again until it answered. */
export const answeredLine = (was: string, attempt: number): string =>
  `${was}. It answered on try ${attempt}.`

export type WaitKind = 'compaction' | 'retry'

/** What a finished line of the chat is about, when it is one of these. */
export function waitKind(text: string | undefined): WaitKind | undefined {
  if (!text) return undefined
  if (ANSWERED.test(text)) return 'retry'
  return readLine(text) ? 'compaction' : undefined
}

/** Whether a line says that the conversation could not be compacted. */
export const saysNotCompacted = (text: string | undefined): boolean =>
  text !== undefined && FAILED.test(text)

/**
 * The one line for two of the same kind that follow each other with nothing to see between them;
 * undefined when both have to stay. A compaction that failed is still told once a later one
 * worked ("on try 2"), and one that fails after another worked keeps a line of its own.
 */
export function joinedWaits(
  earlier: string | undefined,
  later: string | undefined,
): string | undefined {
  const kind = waitKind(earlier)
  if (!earlier || !later || !kind || kind !== waitKind(later)) return undefined
  if (kind === 'retry') return later
  const [was, now] = [readLine(earlier)!, readLine(later)!]
  if (was.worked > 0 && now.worked === 0) return undefined
  // The same compaction told twice: word for word, or first only that it is over. The tries
  // before it still count.
  if (was.worked > 0 && now.sizes && earlier === later) return later
  const again = was.worked > 0 && now.sizes && !was.sizes
  return lineOf({
    worked: again ? Math.max(was.worked, now.worked) : was.worked + now.worked,
    failed: was.failed + now.failed,
    sizes: now.sizes && { from: (was.sizes ?? now.sizes).from, to: now.sizes.to },
    why: now.why,
  })
}

function lineOf({ worked, failed, sizes, why }: Compactions): string {
  if (worked === 0)
    return `${NOT_COMPACTED}${failed > 1 ? ` in ${failed} tries` : ''}${why ? `: ${why}` : '.'}`
  const tries =
    failed === 0 ? '' : worked === 1 ? ` on try ${failed + 1}` : ` in ${worked + failed} tries`
  const size = sizes ? `: ${sizes.from} tokens are now ${sizes.to}` : ''
  return `${COMPACTED}${worked > 1 ? ` ${worked} times` : ''}${tries}${size}`
}

const WORKED = new RegExp(
  `^${COMPACTED}(?: (\\d+) times)?(?: on try (\\d+)| in (\\d+) tries)?(?:: (\\S+) tokens are now (\\S+))?$`,
  'u',
)
const FAILED = new RegExp(`^${NOT_COMPACTED}(?: in (\\d+) tries)?(?:\\.|: ([\\s\\S]+))$`, 'u')

/** Also as OpenCode's line stood in the chat until 2026-12-29: still asking, though it was over. */
const ANSWERED = /\. It answered on try \d+\.$| — retrying(?: in [\dhms ]+)?(?: \(attempt \d+\))?$/u

function readLine(text: string): Compactions | undefined {
  const worked = WORKED.exec(text)
  if (worked) {
    const [, times = '1', on, tries, from, to] = worked
    const count = Number(times)
    return {
      worked: count,
      failed: on ? Number(on) - 1 : tries ? Number(tries) - count : 0,
      ...(from && to ? { sizes: { from, to } } : {}),
    }
  }
  const failed = FAILED.exec(text)
  if (!failed) return undefined
  const [, tries = '1', why] = failed
  return { worked: 0, failed: Number(tries), ...(why ? { why } : {}) }
}
