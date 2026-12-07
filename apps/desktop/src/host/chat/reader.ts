/**
 * Reads Claude Code's stream and says what happened in Yolren's terms: text as it's
 * written, thinking, each tool call and how it ended (an edit with its change), what the
 * agent is doing right now, and when a turn is over.
 *
 * The stream comes twice over. With partial messages on, a reply first arrives in pieces
 * (`stream_event`: a block starts, its text comes in deltas), then each finished block
 * again as a whole `assistant` message. The pieces make an item appear and fill; the whole
 * block settles it. A tool's result comes back as a `user` message, with Claude Code's
 * structured result beside it. A helper agent's calls carry the call that started it
 * (`parent_tool_use_id`); only its tool calls are shown, under that call.
 *
 * Claude Code's own task tools (TaskCreate and TaskUpdate, or the older TodoWrite) are the
 * chat's task list too, like Yolren's update_plan: an agent that keeps its list with them
 * shows the same card, changing as it works, and those calls aren't drawn as steps.
 */
import type { ChatFile, ChatInfo, ChatItem, ChatTask } from '@yolren/contracts'
import { describe, outcome, pullRequestIn } from './describe'
import { MODES } from './session'
import { isOwnTool } from './tools'

type Message = Record<string, unknown>

/** Where what's read goes (the service applies it to the chat and tells the windows). */
export type Sink = {
  item: (item: ChatItem) => void
  add: (id: string, text: string) => void
  info: (info: Partial<ChatInfo>) => void
  /** An item as it stands, to change it. */
  get: (id: string) => ChatItem | undefined
}

export type TurnEnd = {
  state: 'done' | 'stopped' | 'failed'
  tokens: { in: number; out: number; cached: number }
  /** What the agent says the conversation has cost since it started, in dollars. */
  cost: number
  error?: string
  /** It ended because the account's limit ran out. */
  limit: boolean
}

const fields = (value: unknown): Message =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Message) : {}
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

export const toolId = (use: string) => `tool:${use}`

/** Claude Code's own tools for its task list: drawn as the chat's tasks, not as steps. */
const TASK_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'])

/** Calls that aren't shown as tool calls: Yolren's own tools (what they say is drawn as
    what it is), the question tool (drawn as a question), the agent's task list (drawn as
    the tasks), and looking tools up. */
const hidden = (name: string) =>
  isOwnTool(name) || name === 'AskUserQuestion' || name === 'ToolSearch' || TASK_TOOLS.has(name)

/** A task's state as Yolren has it, from Claude Code's word for it. */
const taskState = (theirs: unknown): ChatTask['state'] =>
  theirs === 'completed' || theirs === 'done'
    ? 'done'
    : theirs === 'in_progress'
      ? 'running'
      : 'pending'

/** The most tasks shown, and the most of one's words (as update_plan's are kept). */
const TASKS_MOST = 12
const taskText = (value: unknown) => str(value).trim().slice(0, 120)

/** Yolren's permission mode for one of Claude Code's. */
export function modeOf(theirs: unknown): ChatInfo['setup']['mode'] | null {
  for (const [ours, name] of Object.entries(MODES))
    if (name === theirs) return ours as keyof typeof MODES
  return null
}

export class Reader {
  /** The files this turn changed, by path. */
  readonly files = new Map<string, ChatFile>()
  /** What Claude Code said of the turn when it ended, for a turn the agent didn't wrap up. */
  summary: { detail: string } | null = null
  /** Claude Code's id for the last thing the agent itself said this turn: where the
      conversation stands, for going back to it or forking from it. */
  point = ''
  /** The permission mode changed (Claude Code's own doing, or as asked). */
  onMode: (mode: ChatInfo['setup']['mode']) => void = () => {}
  private readonly calls = new Map<string, { name: string; input: unknown }>()
  /** The agent's own task list (its Task tools), by its ids, in the order they were made. */
  private readonly tasks = new Map<string, ChatTask>()
  /** Items still being written, by the reply and block they belong to. */
  private readonly live = new Map<string, string[]>()
  private limit = false
  private message = ''
  private serial = 0

  constructor(
    private readonly cwd: string,
    private readonly sink: Sink,
  ) {}

  /** A new turn: what the last one changed and said is done with. */
  begin() {
    this.files.clear()
    this.summary = null
    this.point = ''
    this.limit = false
    this.live.clear()
  }

  /** The agent's own list as it stands, shown as the chat's tasks. */
  private showTasks() {
    this.sink.info({ tasks: [...this.tasks.values()].slice(0, TASKS_MOST) })
  }

  /** A call to one of Claude Code's task tools, as it's made: TodoWrite carries the whole
      list; TaskUpdate changes one task by its id (a new state, new words, or gone). A
      TaskCreate is read when its result says which id it got (`taskMade`). */
  private taskCall(name: string, input: unknown) {
    const given = fields(input)
    if (name === 'TodoWrite') {
      this.tasks.clear()
      list(given['todos']).forEach((each, at) => {
        const todo = fields(each)
        const text = taskText(todo['content'])
        if (text) this.tasks.set(String(at), { text, state: taskState(todo['status']) })
      })
      this.showTasks()
    } else if (name === 'TaskUpdate') {
      const id = str(given['taskId'])
      const was = this.tasks.get(id)
      if (!was) return
      if (given['status'] === 'deleted') this.tasks.delete(id)
      else
        this.tasks.set(id, {
          text: taskText(given['subject']) || was.text,
          state: given['status'] === undefined ? was.state : taskState(given['status']),
        })
      this.showTasks()
    }
  }

  /** A TaskCreate that worked: the task joins the list under the id Claude Code gave it
      (in its structured result, else in what it said: "Task #3 created"). */
  private taskMade(input: unknown, result: unknown, content: unknown) {
    const text = taskText(fields(input)['subject'])
    if (!text) return
    const said =
      typeof content === 'string'
        ? content
        : list(content)
            .map((part) => str(fields(part)['text']))
            .join(' ')
    const id =
      str(fields(fields(result)['task'])['id']) ||
      /#(\w+)/.exec(said)?.[1] ||
      String(this.tasks.size + 1)
    // A list finished and left behind gives way to the new one.
    if ([...this.tasks.values()].every((task) => task.state === 'done')) this.tasks.clear()
    this.tasks.set(id, { text, state: 'pending' })
    this.showTasks()
  }

  private pull(text: string) {
    const found = pullRequestIn(text)
    if (found) this.sink.info({ pr: found })
  }

  private track(key: string, id: string) {
    const ids = this.live.get(key) ?? []
    ids.push(id)
    this.live.set(key, ids)
  }

  /** The item a finished block settles: the one its pieces started, or a new one. */
  private settle(key: string, prefix: string) {
    return this.live.get(key)?.shift() ?? `${prefix}:${key}:${++this.serial}`
  }

  /** Whatever is still marked as being written or thought isn't any more. */
  settleAll() {
    for (const ids of this.live.values())
      for (const id of ids) {
        const item = this.sink.get(id)
        if (item?.kind === 'text' || item?.kind === 'thinking')
          this.sink.item({ ...item, live: false })
      }
    this.live.clear()
  }

  private piece(message: Message) {
    if (message['parent_tool_use_id']) return
    const event = fields(message['event'])
    const reply = str(message['api_message_id']) || this.message
    if (event['type'] === 'message_start') {
      this.message = str(fields(event['message'])['id'])
      return
    }
    const index = Number(event['index']) || 0
    if (event['type'] === 'content_block_start') {
      const block = fields(event['content_block'])
      if (block['type'] === 'text') {
        const id = `t:${reply}:${index}`
        this.track(`text:${reply}`, id)
        this.sink.item({ id, kind: 'text', text: '', live: true })
      } else if (block['type'] === 'thinking') {
        const id = `th:${reply}:${index}`
        this.track(`thinking:${reply}`, id)
        this.sink.item({ id, kind: 'thinking', live: true })
      } else if (block['type'] === 'tool_use') {
        const name = str(block['name'])
        if (hidden(name)) return
        this.sink.item({
          id: toolId(str(block['id'])),
          kind: 'tool',
          name,
          ...describe(name, {}, this.cwd),
          state: 'running',
        })
      }
      return
    }
    if (event['type'] === 'content_block_delta') {
      const delta = fields(event['delta'])
      if (delta['type'] === 'text_delta' && delta['text'])
        this.sink.add(`t:${reply}:${index}`, str(delta['text']))
    }
  }

  private said(message: Message) {
    const reply = fields(message['message'])
    const id = str(reply['id'])
    const parent = str(message['parent_tool_use_id'])
    if (message['error'] === 'rate_limit') this.limit = true
    // The stream's own id for this message (not the reply's: one reply comes as several).
    if (!parent && str(message['uuid'])) this.point = str(message['uuid'])
    for (const each of list(reply['content'])) {
      const block = fields(each)
      if (block['type'] === 'tool_use') {
        const name = str(block['name'])
        const use = str(block['id'])
        this.calls.set(use, { name, input: block['input'] })
        if (!parent && TASK_TOOLS.has(name)) this.taskCall(name, block['input'])
        if (hidden(name)) continue
        const was = this.sink.get(toolId(use))
        this.sink.item({
          ...(was?.kind === 'tool' ? was : {}),
          id: toolId(use),
          kind: 'tool',
          name,
          ...describe(name, block['input'], this.cwd),
          state: was?.kind === 'tool' && was.state !== 'running' ? was.state : 'running',
          ...(parent ? { parent: toolId(parent) } : {}),
        })
      } else if (parent) {
        // A helper's own words stay with the helper.
      } else if (block['type'] === 'text') {
        const text = str(block['text'])
        this.sink.item({ id: this.settle(`text:${id}`, 't'), kind: 'text', text })
        this.pull(text)
      } else if (block['type'] === 'thinking') {
        const ms = Number(message['thinking_duration_ms'])
        this.sink.item({
          id: this.settle(`thinking:${id}`, 'th'),
          kind: 'thinking',
          ...(ms > 0 ? { ms } : {}),
        })
      }
    }
  }

  private results(message: Message) {
    const meta = list(message['tool_result_meta']).map(fields)
    for (const each of list(fields(message['message'])['content'])) {
      const block = fields(each)
      if (block['type'] !== 'tool_result') continue
      const use = str(block['tool_use_id'])
      const call = this.calls.get(use)
      const was = this.sink.get(toolId(use))
      if (
        call?.name === 'TaskCreate' &&
        block['is_error'] !== true &&
        !message['parent_tool_use_id']
      )
        this.taskMade(call.input, message['tool_use_result'], block['content'])
      if (!call || was?.kind !== 'tool') continue
      const failed = block['is_error'] === true
      const decision = fields(meta.find((one) => one['id'] === use)?.['permission_decision'])
      const denied = failed && (decision['decision'] === 'reject' || was.state === 'denied')
      const out = outcome(call.name, message['tool_use_result'], block['content'], failed, this.cwd)
      // What it wanted to change (shown while it asked) gives way to what it changed.
      const { always: _always, hunks: _hunks, file: _file, ...rest } = was
      this.sink.item({
        ...rest,
        ...(denied && was.hunks ? { hunks: was.hunks } : {}),
        ...(denied && was.file ? { file: was.file } : {}),
        state: denied ? 'denied' : failed ? 'failed' : 'done',
        ...(denied ? {} : out),
      })
      if (out.file && !failed) {
        const before = this.files.get(out.file.path)
        this.files.set(out.file.path, {
          path: out.file.path,
          added: (before?.added ?? 0) + out.file.added,
          removed: (before?.removed ?? 0) + out.file.removed,
          ...(before?.created || out.file.created ? { created: true } : {}),
        })
      }
      if (out.output && call.name === 'Bash') this.pull(out.output)
    }
  }

  private system(message: Message) {
    switch (message['subtype']) {
      case 'init': {
        const mode = modeOf(message['permissionMode'])
        if (mode) this.onMode(mode)
        this.sink.info({
          ...(str(message['session_id']) ? { session: str(message['session_id']) } : {}),
          ...(str(message['model']) ? { model: str(message['model']) } : {}),
        })
        break
      }
      case 'status': {
        const mode = modeOf(message['permissionMode'])
        if (mode) this.onMode(mode)
        if (message['status'] === 'compacting')
          this.sink.info({ doing: 'Making room in the conversation' })
        break
      }
      case 'task_summary':
        this.sink.info({ doing: str(message['detail']) })
        break
      case 'api_retry':
        this.sink.info({ doing: 'Waiting to try again' })
        break
      case 'post_turn_summary':
        this.summary = { detail: str(message['status_detail']) }
        break
      case 'compact_boundary':
        this.sink.item({
          id: `note:compact:${++this.serial}:${Date.now()}`,
          kind: 'notice',
          text: 'The conversation was shortened to make room.',
        })
        break
    }
  }

  private ended(message: Message): TurnEnd {
    const usage = fields(message['usage'])
    const n = (key: string) => Number(usage[key]) || 0
    const reason = str(message['terminal_reason'])
    const stopped = reason.startsWith('aborted')
    const failed = message['is_error'] === true && !stopped
    const status = Number(message['api_error_status'])
    if (failed && status === 429) this.limit = true
    const error = failed
      ? (str(message['result']) || 'The agent stopped on an error.').split('\n')[0]!.slice(0, 300)
      : ''
    return {
      state: stopped ? 'stopped' : failed ? 'failed' : 'done',
      tokens: {
        in: n('input_tokens') + n('cache_creation_input_tokens'),
        out: n('output_tokens'),
        cached: n('cache_read_input_tokens'),
      },
      cost: Number(message['total_cost_usd']) || 0,
      ...(error ? { error } : {}),
      limit: this.limit && (failed || stopped),
    }
  }

  /** Reads one message of the stream. Returns how the turn ended, when it's its last. */
  take(message: Message): TurnEnd | null {
    switch (message['type']) {
      case 'stream_event':
        this.piece(message)
        break
      case 'assistant':
        this.said(message)
        break
      case 'user':
        this.results(message)
        break
      case 'system':
        this.system(message)
        break
      case 'rate_limit_event':
        if (fields(message['rate_limit_info'])['status'] === 'rejected') this.limit = true
        break
      case 'result':
        return this.ended(message)
    }
    return null
  }

  /** The call a request to use a tool is about, as it was made. */
  call(use: string) {
    return this.calls.get(use)
  }
}
