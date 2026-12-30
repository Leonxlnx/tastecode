import type { DomainEvent, Item, PlanStep } from '@harness/contracts'
import { commandOf, effectiveToolKind } from './approvals.js'
import { GrokCompactions, type GrokCompaction } from './compactions.js'
import { changedRegions, type ChangedRegion } from './line-diff.js'
import type {
  ContentBlock,
  SessionUpdate,
  ToolCallContent,
  ToolCallFields,
  ToolKind,
} from './protocol.js'
import { pathsOfToolCall } from './workspace-paths.js'

type DiffPart = Extract<ToolCallContent, { type: 'diff' }>

/**
 * Translate one `session/update` into domain events.
 *
 * ACP streams text in chunks with no item identity of its own, so consecutive
 * chunks of the same kind have to be folded into one item here. `Streamer`
 * holds that little bit of state; without it every chunk becomes its own
 * message bubble and a paragraph arrives as thirty rows.
 */

/** ACP tool kinds mapped onto how we render them. */
const KIND_TO_ITEM = new Map<ToolKind, Item['type']>([
  ['execute', 'command'],
  ['edit', 'file_change'],
  ['delete', 'file_change'],
  ['move', 'file_change'],
  ['think', 'reasoning'],
])

type ToolState = {
  itemId: string
  kind?: ToolKind
  /** The kind is read from what the call carries: the agent named none. */
  inferred?: boolean
  /** The command its input named. */
  command?: string
  title?: string
  /** What the tool has produced so far, as the last update that carried any had it. */
  output?: string
  finished?: boolean
  /** The file the call names; its completion often names none. */
  path?: string
  /** The edits the call named last: a permissioned one says them only before it runs. */
  edits?: DiffPart[]
  /** A web search: what was searched and the pages it found, as far as they have arrived. */
  search?: WebSearch
}

/** What a tool call does, as far as its frames have said. */
type NamedCall = Pick<ToolCallFields, 'kind' | 'title' | 'rawInput'>

type WebSearch = { query?: string; sources?: string[] }

/** A tool call still under way, and how much of its row has been sent. */
type RunningTool = {
  item: Item
  /** What the row's text says before the tool's output: its name, or a search and its sources. */
  head: string
  sentText: string
  sentAt: number
}

/**
 * How often a running call's output is sent again in full when it no longer continues what was
 * sent (an agent that keeps only the tail of a long output). Grok repeats up to its whole
 * buffer ten times a second, and every one of them would be stored.
 */
const REWRITE_INTERVAL_MS = 5_000

export class Streamer {
  #turnId: string
  /** The item currently accumulating text, per kind. */
  #open = new Map<'message' | 'reasoning', Item>()
  /**
   * What each tool call was when it started.
   *
   * `tool_call_update` carries only what changed, so the completion frame
   * usually has no `kind` and no `title`. Without this a finished command
   * arrives as an anonymous "tool" and replaces the row that showed what was
   * actually run.
   */
  #tools = new Map<string, ToolState>()
  /** Tool calls reported as started and not yet finished. */
  #running = new Map<string, RunningTool>()
  /** How often each tool call id has been reused after its call finished. */
  #reuses = new Map<string, number>()
  #counter = 0
  /** Distinguishes successive id-less tool calls within one turn. */
  #anonymousSeq = 0

  readonly #compactions: GrokCompactions

  constructor(turnId: string) {
    this.#turnId = turnId
    this.#compactions = new GrokCompactions(turnId)
  }

  /**
   * Record what a tool call is before any update mentions it.
   *
   * A call that needs permission is described only in the permission request,
   * which is a JSON-RPC request rather than a session update. Its first and
   * only update is the completion, and that one carries no kind or title.
   * Returns what is known of the call now, with what earlier frames said.
   */
  note(toolCallId: string, call: ToolCallFields): NamedCall {
    const known = this.#call(toolCallId, true)
    const ownCommand = commandOf(call.rawInput)
    const command = ownCommand ?? known.command
    // An edit only by the look of an earlier frame is none once the call names a command:
    // passed on as the agent's own word, Auto would allow the command without a question.
    const kind = call.kind ?? (known.inferred && command ? undefined : known.kind)
    const title = call.title ?? known.title
    const named = { ...(kind ? { kind } : {}), ...(title ? { title } : {}) }
    this.#tools.set(toolCallId, {
      ...known,
      ...named,
      ...(command ? { command } : {}),
      ...changeOf(call, known),
    })
    if (ownCommand || !command) return named
    const input = call.rawInput
    const fields = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
    return { ...named, rawInput: { ...fields, command } }
  }

  /** Called when a turn ends, so the next one does not append to a stale item. */
  reset(): void {
    this.#open.clear()
    this.#tools.clear()
    this.#running.clear()
  }

  /**
   * Finish streamed items before the turn closes so history has immutable text.
   * A tool call the agent never reported finishing would otherwise stay
   * `started` in the log forever; it takes the status of the turn that ended.
   */
  finish(toolStatus: 'completed' | 'failed' = 'completed'): DomainEvent[] {
    const events = [this.#complete('message'), this.#complete('reasoning')].filter(
      (event): event is DomainEvent => event !== undefined,
    )
    for (const { item } of this.#running.values()) {
      events.push({ type: 'item.completed', item: { ...item, status: toolStatus } })
    }
    events.push(...this.#compactions.end())
    this.#tools.clear()
    this.#running.clear()
    return events
  }

  /** What Grok says of a compaction: like a tool call, it stands between what is written. */
  compaction(name: GrokCompaction, error?: unknown): DomainEvent[] {
    return [...this.#closeText(), ...this.#compactions.on(name, error)]
  }

  translate(update: SessionUpdate): DomainEvent[] {
    const events = this.#translate(update)
    // More of a call that already ran does not say that Grok goes on.
    if (events.length === 0 || update.sessionUpdate === 'tool_call_update') return events
    const waited = this.#compactions.goesOn()
    return waited.length > 0 ? [...waited, ...events] : events
  }

  #translate(update: SessionUpdate): DomainEvent[] {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        return this.#chunk('message', textOf(update.content))
      case 'agent_thought_chunk':
        return this.#chunk('reasoning', textOf(update.content))
      case 'tool_call':
      case 'tool_call_update':
        return this.#toolCall(update)
      case 'plan':
        return [{ type: 'plan.updated', turnId: this.#turnId, steps: toPlanSteps(update) }]
      default:
        // Modes, available commands, and whatever an agent invents next. Not
        // dropping them silently would mean rendering noise; they are logged
        // by the adapter instead.
        return []
    }
  }

  /**
   * Text arrives in chunks. The first opens an item, the rest are deltas
   * against it — which is what lets the UI render a growing paragraph rather
   * than a list of fragments.
   */
  #chunk(kind: 'message' | 'reasoning', text: string): DomainEvent[] {
    if (!text) return []

    // Thinking and answering alternate. Close the other kind's item so a later
    // thought starts below the answer it follows instead of joining the first.
    const other = this.#complete(kind === 'message' ? 'reasoning' : 'message')
    const closed = other ? [other] : []

    const existing = this.#open.get(kind)
    if (existing) {
      this.#open.set(kind, { ...existing, text: (existing.text ?? '') + text })
      return [
        ...closed,
        { type: 'item.delta', turnId: this.#turnId, itemId: existing.id, textDelta: text },
      ]
    }

    const id = `${this.#turnId}-${kind}-${++this.#counter}`
    const item: Item = {
      id,
      turnId: this.#turnId,
      type: kind,
      status: 'started',
      ...(kind === 'message' ? { role: 'assistant' as const } : {}),
      text,
      createdAt: Date.now(),
    }
    this.#open.set(kind, item)
    return [
      ...closed,
      {
        type: 'item.started',
        item,
      },
    ]
  }

  #complete(kind: 'message' | 'reasoning'): DomainEvent | undefined {
    const item = this.#open.get(kind)
    if (!item) return undefined
    this.#open.delete(kind)
    // How long it thought, for a chat read back later: the protocol says it nowhere.
    const thought =
      kind === 'reasoning' ? { durationMs: Math.max(0, Date.now() - item.createdAt) } : {}
    return { type: 'item.completed', item: { ...item, status: 'completed', ...thought } }
  }

  #toolCall(update: SessionUpdate): DomainEvent[] {
    // One shared slot for id-less frames: a fresh id per update would split a
    // call and its completion into two items, the first spinning forever. The
    // sequence number advances when a call finishes, so the NEXT id-less call
    // gets its own item instead of inheriting this one's identity and output.
    const id = update.toolCallId ?? `${this.#turnId}-tool-anonymous-${this.#anonymousSeq}`

    // An update carries only what changed. Fall back to what we recorded when
    // this call started, so a completion does not erase its own identity. The
    // content it does carry replaces the last one, as ACP has it: Grok sends a
    // command's output from the start again with every new piece.
    const known = this.#call(id, update.sessionUpdate === 'tool_call')
    const kind = effectiveToolKind({
      kind: update.kind ?? known.kind,
      ...(Array.isArray(update.content) ? { content: update.content } : {}),
      ...(update.rawInput === undefined ? {} : { rawInput: update.rawInput }),
    })
    const inferred = !update.kind && (known.inferred || !known.kind)
    const command = commandOf(update.rawInput) ?? known.command
    const title = update.title ?? known.title
    const output = outputOf(update.content) || known.output
    const finished = update.status === 'completed' || update.status === 'failed'
    const search = webSearchOf(update, title, known.search)
    const change = changeOf(
      {
        ...(update.locations ? { locations: update.locations } : {}),
        ...(Array.isArray(update.content) ? { content: update.content } : {}),
        ...(update.rawInput === undefined ? {} : { rawInput: update.rawInput }),
      },
      known,
    )
    this.#tools.set(id, {
      itemId: known.itemId,
      ...(kind ? { kind, ...(inferred ? { inferred } : {}) } : {}),
      ...(command ? { command } : {}),
      ...(title ? { title } : {}),
      ...(output ? { output } : {}),
      ...(finished ? { finished } : {}),
      ...(search ? { search } : {}),
      ...change,
    })

    const type = (kind && KIND_TO_ITEM.get(kind)) ?? 'tool_call'
    const item: Item = {
      id: known.itemId,
      turnId: this.#turnId,
      type,
      status: update.status === 'failed' ? 'failed' : finished ? 'completed' : 'started',
      createdAt: Date.now(),
    }

    let head = ''
    if (search) {
      // Written the way a Claude Code web search reads (tool-call-text.ts): the tool, its
      // query as arguments, then what it found, so the row names the query and opens to it.
      head = [
        'WebSearch',
        ...(search.query ? [JSON.stringify({ query: search.query })] : []),
        ...(search.sources ?? []),
      ].join('\n')
    } else if (type === 'command') {
      // The title is where the command line appears; `rawInput` is agent-specific and not
      // reliably present. It is needed where the title is only the start of it ("npm"), or the
      // chat could not say later what was allowed.
      item.command =
        command && (!title || command.startsWith(title)) ? command : (title ?? 'command')
    } else if (type === 'file_change') {
      item.path = change.path ?? title ?? ''
    } else {
      head = title ?? 'tool'
    }
    const text = [head, output].filter(Boolean).join('\n')
    if (text) item.text = text

    const running = this.#running.get(id)
    if (!finished) {
      if (running && sameCall(running, item, head)) return this.#outputOf(running, item)
      this.#running.set(id, { item, head, sentText: text, sentAt: Date.now() })
      return [...this.#closeText(), { type: 'item.started', item }]
    }

    this.#running.delete(id)
    if (!update.toolCallId) {
      this.#tools.delete(id)
      this.#anonymousSeq++
    }
    // Only an edit that went through changed its files: a refused one did not. The turn's own
    // diff is the server's to build from its checkpoint. An agent names the replaced passage
    // here, not where in the file it stood, and no patch that Undo could reverse comes of that.
    const files =
      type === 'file_change' && item.status === 'completed' ? editedFiles(change.edits ?? []) : []
    const items =
      files.length === 0
        ? [item]
        : files.map((file, index) => ({
            ...item,
            ...file,
            ...(index > 0 ? { id: `${item.id}:${index + 1}` } : {}),
          }))
    return [
      ...this.#closeText(),
      ...items.map((done) => ({ type: 'item.completed' as const, item: done })),
    ]
  }

  /**
   * A tool call interrupts the prose and thinking around it. Complete both before the tool so
   * their text remains immutable and whatever follows the tool starts a fresh item below it.
   */
  #closeText(): DomainEvent[] {
    return [this.#complete('reasoning'), this.#complete('message')].filter(
      (event): event is DomainEvent => event !== undefined,
    )
  }

  /** What an update of a running call adds to the output its row already has. */
  #outputOf(running: RunningTool, item: Item): DomainEvent[] {
    const text = item.text ?? ''
    running.item = { ...item, createdAt: running.item.createdAt }
    if (text === running.sentText) return []
    if (text.startsWith(running.sentText)) {
      const textDelta = text.slice(running.sentText.length)
      running.sentText = text
      return [{ type: 'item.delta', turnId: this.#turnId, itemId: item.id, textDelta }]
    }
    if (Date.now() - running.sentAt < REWRITE_INTERVAL_MS) return []
    running.sentText = text
    running.sentAt = Date.now()
    return [{ type: 'item.started', item: running.item }]
  }

  /**
   * What is known about the call a tool call id names now.
   *
   * Grok reuses ids one call after another. A call starting under the id of
   * one that already finished gets its own item and none of the earlier
   * state; sharing them replaced the first call's row with the second and
   * appended the second call's output to the first's.
   */
  #call(toolCallId: string, starting: boolean): ToolState {
    const known = this.#tools.get(toolCallId)
    if (!known) return { itemId: toolCallId }
    if (!starting || !known.finished) return known
    const reuse = (this.#reuses.get(toolCallId) ?? 0) + 1
    this.#reuses.set(toolCallId, reuse)
    return { itemId: `${toolCallId}#${reuse}` }
  }
}

/** Grok's titles for its web searches: "Web search: <term>" (built in, run by xAI) and
    `Web search: "<query>"` (its client tool); the term may be empty and never filled in. */
const WEB_SEARCH_TITLE = /^web search:?\s*/i

/**
 * What a web search call searched and found, merged with what earlier frames said, or
 * undefined when the call is no web search. Read from the fields Grok's own client reads
 * (grok.exe, xai-grok-pager acp/tracker.rs): `search_term` or `query` in the input, the
 * Responses API `action` (`/action/query`, `/action/sources`) in the input or the output,
 * else the term after "Web search:" in the title.
 */
function webSearchOf(
  update: SessionUpdate,
  title: string | undefined,
  known: WebSearch | undefined,
): WebSearch | undefined {
  const input = record(update.rawInput)
  const output = record(update.rawOutput)
  const action = { ...record(input.action), ...record(output.action) }
  const titled = title !== undefined && WEB_SEARCH_TITLE.test(title)
  if (!known && !titled && action.type !== 'search') return undefined
  const fromTitle = titled ? title.replace(WEB_SEARCH_TITLE, '').replace(/^"(.*)"$/, '$1') : ''
  const query =
    [input.query, input.search_term, action.query, output.query, fromTitle]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .find(Boolean) ?? known?.query
  const found = sourcesOf(action.sources ?? output.sources)
  const sources = found.length > 0 ? found : known?.sources
  return { ...(query ? { query } : {}), ...(sources ? { sources } : {}) }
}

/** The pages a search found, one line each: "Title - https://…" or the address alone. */
function sourcesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (typeof entry === 'string') return entry.trim() ? [entry.trim()] : []
    const source = record(entry)
    const url = typeof source.url === 'string' ? source.url : ''
    const name = typeof source.title === 'string' ? source.title.trim() : ''
    if (!url) return name ? [name] : []
    return [name ? `${name} - ${url}` : url]
  })
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function textOf(content: SessionUpdate['content']): string {
  if (!content || Array.isArray(content)) return ''
  if (content.text !== undefined) return content.text
  const shown = attachedOf(content)
  return shown && `\n\n${shown}\n\n`
}

/** Text a tool produced, so a command's output is visible under the command. */
function outputOf(content: SessionUpdate['content']): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((part) =>
      part.type === 'content' && part.content
        ? (part.content.text ?? `\n${attachedOf(part.content)}\n`)
        : '',
    )
    .join('')
    .trim()
}

/** What stands for a piece that is no text: its address, or that it can't be shown. */
function attachedOf({ type, uri, name }: ContentBlock): string {
  const what = { image: 'picture', audio: 'recording', resource_link: 'file' }[type ?? '']
  if (!what) return ''
  const address = uri && /^(?:https?|file):\/\/[^\s()<>]+$/i.test(uri) ? uri : undefined
  const label = name?.replace(/[[\]\r\n]/g, ' ').trim()
  return address
    ? `[${label || `The ${what}`}](${address})`
    : `(A ${what} came here, which can’t be shown yet.)`
}

/** The file and the edits a call names, as this frame has them, else as earlier ones did. */
function changeOf(call: ToolCallFields, known: ToolState): Pick<ToolState, 'path' | 'edits'> {
  const named = (call.content ?? []).filter((part): part is DiffPart => part.type === 'diff')
  const edits = named.length > 0 ? named : known.edits
  const path = pathsOfToolCall(call)[0] ?? known.path
  return { ...(path ? { path } : {}), ...(edits ? { edits } : {}) }
}

/** Whether a running call's row still says the same, apart from the tool's output. */
function sameCall(running: RunningTool, item: Item, head: string): boolean {
  return (
    running.head === head &&
    running.item.type === item.type &&
    running.item.command === item.command &&
    running.item.path === item.path
  )
}

/** The lines kept around a change. */
const CONTEXT_LINES = 3

type EditedFile = Required<Pick<Item, 'path' | 'linesAdded' | 'linesRemoved'>> & { text?: string }

/**
 * The files a call's edits changed, each with its lines counted and the unified diff its row
 * opens to. An agent names the whole file or only the replaced passage; the lines both texts
 * share are not part of the change.
 */
function editedFiles(edits: readonly DiffPart[]): EditedFile[] {
  const byPath = new Map<string, DiffPart[]>()
  for (const edit of edits) {
    if (edit.path) byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), edit])
  }
  return [...byPath].map(([path, parts]) => {
    const hunks = parts.flatMap(changedLines)
    // Grok sends an empty old text for a file it creates, others null.
    const created = parts.every((part) => part.oldText === null || part.oldText === '')
    return {
      path,
      linesAdded: hunks.reduce((sum, hunk) => sum + hunk.added, 0),
      linesRemoved: hunks.reduce((sum, hunk) => sum + hunk.removed, 0),
      ...(hunks.length > 0
        ? {
            text: [
              `diff --git a/${path} b/${path}`,
              created ? '--- /dev/null' : `--- a/${path}`,
              `+++ b/${path}`,
              ...hunks.flatMap((hunk) => hunk.lines),
            ].join('\n'),
          }
        : {}),
    }
  })
}

type ChangedLines = { added: number; removed: number; lines: string[] }

/** One edit as hunks, one for each place it changed; changes close to each other share one. */
function changedLines(edit: DiffPart): ChangedLines[] {
  const before = linesOf(edit.oldText)
  const after = linesOf(edit.newText)
  const places: ChangedRegion[][] = []
  for (const region of changedRegions(before, after)) {
    const last = places.at(-1)?.at(-1)
    if (last && region.from - last.from - last.removed <= 2 * CONTEXT_LINES)
      places.at(-1)!.push(region)
    else places.push([region])
  }
  return places.map((regions) => hunkOf(before, after, regions))
}

function hunkOf(before: string[], after: string[], regions: ChangedRegion[]): ChangedLines {
  const { from, to } = regions[0]!
  const above = before.slice(Math.max(0, from - CONTEXT_LINES), from)
  const body = regions.flatMap((region, index) => {
    const end = region.from + region.removed
    const same = before.slice(end, regions[index + 1]?.from ?? end + CONTEXT_LINES)
    return [
      ...before.slice(region.from, end).map((line) => `-${line}`),
      ...after.slice(region.to, region.to + region.added).map((line) => `+${line}`),
      ...same.map((line) => ` ${line}`),
    ]
  })
  const added = regions.reduce((sum, region) => sum + region.added, 0)
  const removed = regions.reduce((sum, region) => sum + region.removed, 0)
  const lines = above.length + body.length
  const side = (start: number, count: number) =>
    `${count > 0 ? start - above.length + 1 : 0},${count}`
  return {
    added,
    removed,
    lines: [
      `@@ -${side(from, lines - added)} +${side(to, lines - removed)} @@`,
      ...above.map((line) => ` ${line}`),
      ...body,
    ],
  }
}

function linesOf(text: string | null | undefined): string[] {
  return text ? text.replace(/\n$/, '').split('\n') : []
}

function toPlanSteps(update: SessionUpdate): PlanStep[] {
  return (update.entries ?? []).map((entry) => ({
    text: entry.content ?? '',
    status:
      entry.status === 'completed'
        ? 'done'
        : entry.status === 'in_progress'
          ? 'running'
          : 'pending',
  }))
}
