/**
 * What Yolren gives an agent on top of its own tools: two tools of Yolren's, and a few
 * lines of instructions about where it's running.
 *
 * The tools are served from inside the host, over the agent's own control channel (Claude
 * Code calls such a server an "sdk" one: it sends each MCP message as a control request and
 * the answer goes back the same way), so there's no extra process and nothing to connect.
 *
 * - update_plan: the agent's task list, the whole list each time. Shown by the chat box
 *   and in the Info panel.
 * - wrap_up: how a turn ends: a recap, and maybe one question with reply buttons. Shown as
 *   the box under the turn.
 */
import type { ChatTask } from '@yolren/contracts'

export const SERVER = 'yolren'
export const PLAN_TOOL = `mcp__${SERVER}__update_plan`
export const WRAP_TOOL = `mcp__${SERVER}__wrap_up`

/** Its own tools never show as tool calls: what they say is drawn as what it is. */
export const isOwnTool = (name: string) => name.startsWith(`mcp__${SERVER}__`)

const TOOLS = [
  {
    name: 'update_plan',
    description:
      'Show the user your task list for this piece of work, and keep it current. Send the whole list every time: short imperative phrases in the order you will do them, with exactly one task in_progress while you work and none when everything is done. Use it for work with more than one step; skip it for answers and one-step changes.',
    inputSchema: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'The task, at most about seven words.' },
              state: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
            },
            required: ['text', 'state'],
          },
        },
      },
      required: ['tasks'],
    },
  },
  {
    name: 'wrap_up',
    description:
      "End a turn that changed files, ran commands or leaves the user a decision. Call it once, as your last tool call, then write your closing message. recap: two or three short sentences on what is now true and what is not done or not checked. ask: only when the next move is a real decision of the user's (an approval, a choice between ways to go), that one decision as a short question, never an open invitation like asking what to do next; it must not repeat the recap. replies: one or two button labels of one to three words that answer the ask, the one you recommend first; an ask always comes with replies. Don't call this tool for a greeting, an answer or conversation, unless the user asks for the summary card.",
    inputSchema: {
      type: 'object',
      properties: {
        recap: { type: 'string' },
        ask: { type: 'string' },
        replies: { type: 'array', maxItems: 2, items: { type: 'string' } },
      },
      required: ['recap'],
    },
  },
]

/** What an agent is told about running here, added to the end of its own instructions. */
export const INSTRUCTIONS = `You are running inside Yolren, a desktop app for coding agents. The user reads your replies in a chat view that renders Markdown and shows each tool call as it happens.

Attachments: images the user attaches sit in their message where they put them, labelled [Image 1], [Image 2] and so on in order; refer to them by those labels. Attached files are labelled [File: name], with their paths listed under the message.

Task list: for work with more than one step, keep a short task list with the ${PLAN_TOOL} tool and update it as you go. The user sees it beside the chat.

Ending a turn: when a turn changed files or ran commands, call ${WRAP_TOOL} once as your last tool call, then write your closing message. Don't call it for greetings, answers or conversation: most turns end with no box. When the user asks for a summary card (or summary box) of what you did, that's this tool: call it then too. Only add its ask when the user has a real decision to make, with reply buttons that answer it.

Pull requests: when asked for one, use git and the gh CLI, and give the pull request's URL in your reply.
`

export type Wrap = { recap: string; ask?: string; replies?: string[] }

const text = (value: unknown, most: number) =>
  typeof value === 'string' ? value.trim().slice(0, most) : ''

/** A task list as the agent sent it, made safe to show. */
function tasksOf(input: unknown): ChatTask[] {
  const list = (input as { tasks?: unknown } | null)?.tasks
  if (!Array.isArray(list)) return []
  return list.slice(0, 12).flatMap((task: unknown): ChatTask[] => {
    const one = task as { text?: unknown; state?: unknown } | null
    const words = text(one?.text, 120)
    if (!words) return []
    const state =
      one?.state === 'done' ? 'done' : one?.state === 'in_progress' ? 'running' : 'pending'
    return [{ text: words, state }]
  })
}

function wrapOf(input: unknown): Wrap | null {
  const one = input as { recap?: unknown; ask?: unknown; replies?: unknown } | null
  const recap = text(one?.recap, 600)
  if (!recap) return null
  const ask = text(one?.ask, 160)
  const replies = Array.isArray(one?.replies)
    ? one.replies.flatMap((reply: unknown) => text(reply, 32) || []).slice(0, 2)
    : []
  // An ask is a decision with buttons that answer it: without them, or just the recap
  // said again, it's left out and the box is the recap alone.
  const asks = ask && replies.length > 0 && ask !== recap
  return { recap, ...(asks ? { ask, replies } : {}) }
}

type Rpc = { id?: unknown; method?: unknown; params?: unknown }

/**
 * Answers one MCP message from the agent to Yolren's server: the JSON-RPC result to send
 * back (a notification gets an empty one; the agent expects an answer to every message).
 */
export function answer(
  message: unknown,
  on: { plan: (tasks: ChatTask[]) => void; wrap: (wrap: Wrap) => void },
): { jsonrpc: '2.0'; id: unknown; result: unknown } {
  const rpc = (message ?? {}) as Rpc
  const reply = (result: unknown) => ({ jsonrpc: '2.0' as const, id: rpc.id ?? 0, result })
  const said = (words: string, isError = false) =>
    reply({ content: [{ type: 'text', text: words }], ...(isError ? { isError } : {}) })
  if (rpc.method === 'initialize') {
    const asked = (rpc.params as { protocolVersion?: unknown } | undefined)?.protocolVersion
    return reply({
      protocolVersion: typeof asked === 'string' ? asked : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: SERVER, version: '1' },
    })
  }
  if (rpc.method === 'tools/list') return reply({ tools: TOOLS })
  if (rpc.method === 'tools/call') {
    const call = (rpc.params ?? {}) as { name?: unknown; arguments?: unknown }
    if (call.name === 'update_plan') {
      const tasks = tasksOf(call.arguments)
      if (tasks.length === 0) return said('Give at least one task, each with text and state.', true)
      on.plan(tasks)
      return said('The user sees the list.')
    }
    if (call.name === 'wrap_up') {
      const wrap = wrapOf(call.arguments)
      if (!wrap) return said('Give a recap.', true)
      on.wrap(wrap)
      return said('Shown under this turn. Now write your closing message.')
    }
    return said('No such tool.', true)
  }
  return reply({})
}
