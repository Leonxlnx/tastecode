/**
 * The window's `imports.*` messages: the chats other agents saved on this computer (Claude
 * Code's and Codex's sessions, and what else the server reads), and bringing chosen ones in.
 * Answered from TasteCode's server (`chatImport.scan`, `chatImport.start`, the
 * `chatImport.progress` push) and told to the window whole (`imports.state`) on every change.
 *
 * A first scan of a large history outlasts one request, so while any source still says
 * `scanning` the list is asked again by itself, one ask at a time, until none does; a source
 * that says `failed` is asked for again too, after RETRY_FAILED_MS and then ever later, until it lists, and so is a
 * list that could not be read at all (`failed` is said meanwhile, not `scanning`). When an
 * import finishes the list is read again, so what came in is marked as here.
 */
import type {
  ClientMessage,
  ImportChat,
  ImportJob,
  ImportsState,
  ImportSource,
} from '@yolren/contracts'
import type { ResultOf } from '../core/dev'
import type { Connection, Emit } from '../core/types'

export type ImportsClientMessage = Extract<ClientMessage, { type: `imports.${string}` }>

type Scan = ResultOf<'chatImport.scan'>
type ServerJob = NonNullable<Scan['job']>

/** How long to wait before asking again while a source is still listing. */
export const RESCAN_MS = 1500
/** How long to wait before asking again while a source's listing failed: the server retries it. */
export const RETRY_FAILED_MS = 10_000
/** The longest that wait grows to while it keeps failing: each ask reads every source again. */
export const RETRY_FAILED_MAX_MS = 5 * 60_000

const wordsOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const sourceOf = ({
  id,
  name,
  provider,
  state,
  workspace,
}: Scan['sources'][number]): ImportSource => ({
  id,
  name,
  state,
  ...(provider ? { agent: provider } : {}),
  ...(workspace ? { workspace } : {}),
})

const chatOf = (chat: Scan['chats'][number]): ImportChat => ({
  id: chat.id,
  source: chat.source,
  title: chat.title,
  folder: chat.folder,
  agent: chat.provider,
  updatedAt: chat.updatedAt,
  continuation: chat.continuation,
  imported: chat.imported,
  ...(chat.pinned ? { pinned: true } : {}),
  ...(chat.archived ? { archived: true } : {}),
})

const jobOf = ({ thread, failedChats, ...job }: ServerJob): ImportJob => ({
  ...job,
  projects: [...job.projects],
  ...(thread ? { chat: thread } : {}),
  ...(failedChats?.length ? { failedChats: failedChats.map((one) => ({ ...one })) } : {}),
})

export function createImportsService(deps: {
  connection: Connection
  emit: Emit
  /** Tests run the clock. */
  later?: (run: () => void, ms: number) => void
}): { handle(message: ImportsClientMessage): void } {
  const { connection, emit } = deps
  const later = deps.later ?? ((run, ms) => void setTimeout(run, ms))
  let scan: Scan | undefined
  let job: ImportJob | undefined
  let failed: string | undefined
  /** The failure is a scan's, so the next scan that works clears it. */
  let readFailed = false
  /** The failure is a start's that was refused: the end of the import under way clears it. */
  let startFailed = false
  /** A start is on its way: another (a double click, a second caller) is not sent meanwhile. */
  let starting = false
  let watching = false
  let queued = false
  let asking = false
  let again = false
  /** The ask planned next. A sooner one takes its place. */
  let waiting: { ms: number } | undefined
  /** How long the next ask after a failure waits. */
  let retry = RETRY_FAILED_MS

  const scanning = () => scan?.sources.some((source) => source.state === 'scanning') ?? false
  const failing = () => scan?.sources.some((source) => source.state === 'failed') ?? false

  const stateOf = (): ImportsState => ({
    known: scan !== undefined,
    // A read that failed is no search under way, whatever the list said before it.
    scanning: !readFailed && (scan === undefined ? watching : scanning()),
    sources: (scan?.sources ?? []).map(sourceOf),
    chats: (scan?.chats ?? []).map(chatOf),
    folders: (scan?.folders ?? []).map((folder) => ({ ...folder })),
    ...(job ? { job } : {}),
    ...(failed ? { failed } : {}),
  })

  /** Tells the window, once for however many changes came together. */
  function say() {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      emit({ type: 'imports.state', imports: stateOf() })
    })
  }

  /** Asks the server for the list; an ask while one is out is made once that one is back. */
  function read() {
    if (asking) {
      again = true
      return
    }
    asking = true
    const ran = job?.state === 'running'
    connection.request('chatImport.scan', {}).then(
      (next) => {
        asking = false
        scan = next
        // A running import shows wherever the list is open; a finished one only where it was
        // followed, so an old result does not greet a later visit.
        if (next.job && (next.job.state === 'running' || job)) job = jobOf(next.job)
        if (readFailed) failed = undefined
        readFailed = false
        // The server names the import it runs, or the last one. None: it started again
        // meanwhile and the import ended with it, so nothing more is heard of it.
        if (!next.job && ran && job?.state === 'running') {
          job = { ...job, state: 'finished', stopped: true }
          failed = 'The import was interrupted.'
        }
        say()
        settle()
      },
      (error: unknown) => {
        asking = false
        failed = wordsOf(error)
        readFailed = true
        startFailed = false
        say()
        settle()
      },
    )
  }

  /** What's next once an ask is back: the one asked meanwhile, or another while listing. */
  function settle() {
    if (again) {
      again = false
      read()
      return
    }
    // A source that failed to list is asked for again too, more slowly: left alone, a count
    // that leaves a tool out would stand until the list happened to be read again.
    const listing = !readFailed && scanning()
    if (!listing && !readFailed && !failing()) {
      retry = RETRY_FAILED_MS
      return
    }
    const next = { ms: listing ? RESCAN_MS : retry }
    // A long wait after failures gives way to a shorter one: the server may be back.
    if (waiting && waiting.ms <= next.ms) return
    if (!listing) retry = Math.min(retry * 2, RETRY_FAILED_MAX_MS)
    waiting = next
    later(() => {
      if (waiting !== next) return
      waiting = undefined
      if (watching) read()
    }, next.ms)
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('chatImport.progress', (next) => {
    const was = job?.state
    job = jobOf(next)
    // "An import is already running." no longer holds once it has ended.
    if (startFailed && was === 'running' && next.state !== 'running') {
      failed = undefined
      startFailed = false
    }
    say()
    if (next.state === 'finished' && was !== 'finished') read()
  })
  connection.onResync(() => {
    retry = RETRY_FAILED_MS
    if (watching) read()
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'imports.watch':
          if (watching) return say()
          watching = true
          say()
          read()
          return
        case 'imports.scan':
          failed = undefined
          startFailed = false
          readFailed = false
          retry = RETRY_FAILED_MS
          say()
          read()
          return
        case 'imports.stop':
          if (job?.state !== 'running') return
          connection.request('chatImport.stop', {}).then(
            () => undefined,
            (error: unknown) => {
              failed = wordsOf(error)
              say()
            },
          )
          return
        case 'imports.workspace':
        case 'imports.start':
          // The button is only disabled once the server's answer says the import runs.
          if (starting || job?.state === 'running') return
          starting = true
          // What the last import came to is over: until this one runs there is none.
          job = undefined
          failed = undefined
          startFailed = false
          say()
          connection
            .request(
              'chatImport.start',
              message.type === 'imports.workspace'
                ? { workspace: message.workspace }
                : { chats: message.chats },
            )
            .then(
              (started) => {
                starting = false
                // A workspace containing only projects can finish before its start reply arrives.
                if (!job) job = jobOf(started)
                say()
              },
              (error: unknown) => {
                starting = false
                failed = wordsOf(error)
                readFailed = false
                startFailed = true
                say()
                read()
              },
            )
          return
      }
    },
  }
}
