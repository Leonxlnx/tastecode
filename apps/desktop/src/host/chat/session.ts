/**
 * One chat's Claude Code, running: the tool started once and kept, talking in lines of JSON
 * (`--input-format stream-json`), as Claude Code's own SDK drives it. Messages go in on its
 * stdin and its work comes out as a stream; beside them run control messages both ways:
 * ours to it (stop, a new permission mode, a title for the chat) and its to us (may it use
 * this tool, a message for Yolren's own tool server).
 *
 * It runs in the chat's folder with the user's own Claude Code setup (their settings,
 * CLAUDE.md, skills and servers), plus Yolren's tools and instructions (tools.ts). Yolren
 * never sees its sign-in: an added account is only a folder Claude Code keeps its own
 * sign-in in (CLAUDE_CONFIG_DIR).
 */
import { JsonLines, within, type Tool } from '../agents/cli'

type Message = Record<string, unknown>

/** Claude Code's names for Yolren's permission modes. */
export const MODES = {
  ask: 'default',
  auto: 'acceptEdits',
  review: 'auto',
  full: 'bypassPermissions',
} as const

export type Start = {
  cwd: string
  /** An added account's folder; none for Claude Code's own sign-in. */
  dir?: string
  model: string
  effort: string
  mode: keyof typeof MODES
  /** A conversation to carry on (Claude Code's id for it). */
  resume?: string
  /** Carried on as a copy, under an id of its own (the one copied stays as it is), and
      with `at` only up to that message of it (Claude Code's id for the message). */
  fork?: { at?: string }
  /** Files written once by the service: Yolren's tool server, and its instructions. */
  serverFile: string
  promptFile: string
  server: string
}

export class Session {
  private readonly lines: JsonLines
  private readonly waiting = new Map<
    string,
    { resolve: (answer: Message) => void; reject: (error: Error) => void }
  >()
  private asked = 0
  private closed = false
  /** Everything it says that isn't an answer to us: its stream. */
  onMessage: (message: Message) => void = () => {}
  /** Something it asks of us: answered with `answer` (or `refuse`). */
  onRequest: (id: string, request: Message) => void = () => {}
  /** It's gone, with its exit code and the last of what it said going. */
  onExit: (code: number | null, said: string) => void = () => {}

  constructor(
    tool: Tool,
    private readonly start: Start,
  ) {
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      // Its asks come to us, over the same channel.
      '--permission-prompt-tool',
      'stdio',
      '--permission-mode',
      // Asked for as "manual" at the start; it reports it as "default".
      start.mode === 'ask' ? 'manual' : MODES[start.mode],
      // Lets Full access be chosen later; it turns nothing on by itself.
      '--allow-dangerously-skip-permissions',
      '--model',
      start.model,
      '--effort',
      start.effort,
      '--mcp-config',
      start.serverFile,
      '--append-system-prompt-file',
      start.promptFile,
      ...(start.resume ? ['--resume', start.resume] : []),
      ...(start.resume && start.fork
        ? ['--fork-session', ...(start.fork.at ? ['--resume-session-at', start.fork.at] : [])]
        : []),
    ]
    this.lines = new JsonLines(tool, args, {
      cwd: start.cwd,
      ...(start.dir ? { env: { CLAUDE_CONFIG_DIR: start.dir } } : {}),
    })
    this.lines.onMessage = (message) => this.take(message)
    void this.lines.exited.then((code) => {
      this.closed = true
      for (const { reject } of this.waiting.values()) reject(new Error('Claude Code stopped'))
      this.waiting.clear()
      this.onExit(code, this.lines.said)
    })
  }

  private take(message: Message) {
    if (message['type'] === 'control_response') {
      const response = (message['response'] ?? {}) as Message
      const id = String(response['request_id'] ?? '')
      const waiter = this.waiting.get(id)
      if (!waiter) return
      this.waiting.delete(id)
      if (response['subtype'] === 'success') waiter.resolve((response['response'] ?? {}) as Message)
      else waiter.reject(new Error(String(response['error'] ?? 'Claude Code refused')))
      return
    }
    if (message['type'] === 'control_request') {
      this.onRequest(String(message['request_id'] ?? ''), (message['request'] ?? {}) as Message)
      return
    }
    // A request it withdrew (it was stopped while waiting for our answer).
    if (message['type'] === 'control_cancel_request') {
      this.onRequest(String(message['request_id'] ?? ''), { subtype: 'cancelled' })
      return
    }
    this.onMessage(message)
  }

  get alive() {
    return !this.closed && this.lines.alive
  }

  /** Asks it something and waits for its answer. */
  ask(request: Message, ms = 20_000, what = 'Claude Code'): Promise<Message> {
    if (!this.alive) return Promise.reject(new Error('Claude Code stopped'))
    const id = `y${++this.asked}`
    const answer = new Promise<Message>((resolve, reject) =>
      this.waiting.set(id, { resolve, reject }),
    )
    this.lines.write({ type: 'control_request', request_id: id, request })
    return within(answer, ms, what).finally(() => this.waiting.delete(id))
  }

  /** Our answer to something it asked. */
  answer(id: string, response: Message) {
    this.lines.write({
      type: 'control_response',
      response: { subtype: 'success', request_id: id, response },
    })
  }

  /** Greets it: it answers with who's signed in and what it can do. Until then it holds
      back anything it would ask Yolren's tool server. */
  hello() {
    return this.ask(
      { subtype: 'initialize', sdkMcpServers: [this.start.server] },
      60_000,
      'Starting Claude Code',
    )
  }

  /** A message from you: text and image blocks, in order. */
  say(content: unknown[]) {
    return this.lines.write({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      session_id: '',
    })
  }

  /** Stops the turn under way; it ends the turn itself and says so in its stream. */
  stop() {
    return this.ask({ subtype: 'interrupt' }, 10_000, 'Stopping').catch(() => ({}))
  }

  /** Lets it go (its input closes and it finishes writing what it has to). */
  close() {
    this.closed = true
    return this.lines.close()
  }
}
