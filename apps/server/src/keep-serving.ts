import { PRODUCT_NAME } from '@harness/contracts/product'

/** Errors nobody handled, this many this close together: a fresh start serves better. */
const MOST = 10
const WITHIN_MS = 60_000
/** Different ones told to the desktop's crash log while this server runs. */
const MOST_TOLD = 20
const MOST_TEXT = 4_000

/** Tells the desktop of an error this server went on after; mirrored in server-supervisor.ts. */
export const SURVIVED_MESSAGE = 'harness:survivedError'
export type SurvivedError = { type: typeof SURVIVED_MESSAGE; text: string }

type Options = {
  /** Ends this server, saving what it can. */
  end: () => void
  log: (line: string) => void
  tell?: ((message: SurvivedError) => void) | undefined
  now?: () => number
}

/**
 * What a serving server does with an error that nobody handled. Node ends the process over it,
 * and with it every chat that is working, though what failed is one pipe, one timer or one
 * program. So it is written down and the server goes on; only when they keep coming does it
 * end, for the desktop to start a fresh one. Not for a server that is still starting: that one
 * has nothing to lose, and its end says why.
 */
export function keepServing({ end, log, tell, now = Date.now }: Options) {
  let recent: number[] = []
  const told = new Set<string>()
  const survived = (error: unknown): void => {
    const text = describe(error)
    log(`[server] an error nobody handled: ${text}`)
    // The same one again and again says nothing new.
    if (told.has(text) || told.size >= MOST_TOLD) return
    told.add(text)
    try {
      tell?.({ type: SURVIVED_MESSAGE, text })
    } catch {
      // The desktop is gone or its channel is closed: the line above is all there is.
    }
  }
  return {
    uncaught: (error: unknown): void => {
      survived(error)
      const at = now()
      recent = [...recent.filter((time) => at - time < WITHIN_MS), at]
      if (recent.length !== MOST + 1) return
      log('[server] Error: too many errors nobody handled; starting again')
      end()
    },
    /** A promise nobody waited for ended nothing before either, so any number of them may fail. */
    rejected: survived,
  }
}

/** Its stack and its system code: with both, the crash log says which program or pipe it was. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return `Error: ${String(error)}`.slice(0, MOST_TEXT)
  const { code, syscall } = error as NodeJS.ErrnoException
  return [
    error.stack || `${error.name}: ${error.message}`,
    ...(code ? [`  code: '${code}'`] : []),
    ...(syscall ? [`  syscall: '${syscall.split(' ')[0]}'`] : []),
  ]
    .join('\n')
    .slice(0, MOST_TEXT)
}

/**
 * What the server says of an error of its port. Once it listens, that is one connection it
 * could not take, on a computer short of memory or of open files: the next one can be, and
 * every other window and chat goes on. Before, it is why it cannot start.
 */
export function portError(error: NodeJS.ErrnoException, port: number, listening: boolean): string {
  if (listening) return `[server] a connection could not be accepted: ${error.message}`
  if (error.code !== 'EADDRINUSE') return `[server] ${error.message}`
  return (
    `[server] port ${port} is already in use — another ${PRODUCT_NAME} server is ` +
    `probably still running. Stop it, or set HARNESS_PORT to a free port.`
  )
}
