/**
 * The chat box's extras, answered by the engine from TasteCode's server (the desktop host has
 * no part): the skills and MCP servers an agent has for a folder, which `$` and `@` list in
 * the box; dictation, which turns what you say into text in the box (Codex's transcription,
 * the one place a provider is named on purpose, AGENTS.md); and Creatify, a marker sent with
 * a message that points the agent at the creative skills TasteCode ships.
 */

/** What `$` lists (an agent's skills) or `@` lists (its MCP servers). */
export type ResourceKind = 'skills' | 'servers'

/** A skill or an MCP server, as the box lists it. */
export type ResourceItem = {
  /** The agent's own id for it. */
  id: string
  /** What the list shows, without its `$` or `@`. */
  name: string
  /** What goes in the message: `$name` for a skill, `@id` for a server. */
  token: string
  description: string
  /** Where it comes from: "Project", "Personal", "System", "Admin". */
  scope: string
  /** Why it can't be used now ("Disabled", "Sign in required", why it failed to start);
      absent: it can. */
  off?: string
  /** The one step that helps then, where it can be taken from here (`agentMcp.do`): sign in,
      turn it on for this project, or connect again. Absent: none can. */
  fix?: 'signIn' | 'turnOn' | 'reconnect'
  /** A server: what it runs or calls, cut as in `AgentMcpServer.detail` (its mark is found by
      it), and whether that is an address. */
  address?: string
  /** A server's tools, each with the name the agent calls it by. */
  tools?: ResourceTool[]
}

/** One tool of an MCP server, as the box lists it. `token`: what goes in the message. */
export type ResourceTool = { name: string; token: string; description: string }

/** A list as it stands. `loading`: the agent is still collecting it, more may come.
    `failed`: it couldn't be read (the list is the last one read, if any). */
export type ResourceList = {
  cwd: string
  /** The agent asked about, as the window named it. */
  agent: string
  /** The account asked about, as the window named it; absent: it named none. */
  account?: string
  kind: ResourceKind
  items: ResourceItem[]
  loading?: boolean
  failed?: boolean
}

/** Whether dictation can be used with an agent, and if not why (the server's reason). */
export type VoiceStatus = {
  agent: string
  available: boolean
  reason?: 'provider_unsupported' | 'sign_in_required' | 'unsupported_auth' | 'codex_too_old'
}

/** Window → engine. */
export type ComposerClientMessage =
  /** Read an agent's skills or MCP servers for a folder: answered by `resources.list`, and
      again unasked when the agent says they changed. `agent` absent: the agent the folder's
      newest chat runs on, else a new chat's. `account`: the account of the agent the message
      goes to (a chat's own, or the one New chat starts on; an id in `agents.state`), whose
      skills and servers are that account's; absent: the one its new chats start on. */
  | { type: 'resources.read'; cwd: string; kind: ResourceKind; agent?: string; account?: string }
  /** Whether dictation can be used with an agent: answered by `voice.status`. */
  | { type: 'voice.check'; agent: string }
  /** A recording to turn into text: a mono 16-bit WAV at 24 kHz, base64, at most two
      minutes. Answered by `voice.text` with the same id. */
  | { type: 'voice.transcribe'; id: string; audio: string; durationMs: number }
  /** Drops a transcription under way: its `voice.text` never comes. */
  | { type: 'voice.cancel'; id: string }

/** Engine → window. */
export type ComposerHostMessage =
  | ({ type: 'resources.list' } & ResourceList)
  | ({ type: 'voice.status' } & VoiceStatus)
  /** What was said, or why it couldn't be turned into text (the server's words). */
  | { type: 'voice.text'; id: string; text?: string; error?: string }

/** Creatify's marker: a file part with this path is no file. The server takes it off and
    puts a note behind the message's words naming the creative skills TasteCode ships, so the
    agent uses the one that fits (apps/server `creatify.ts` knows the same path). */
export const CREATIFY_PATH = 'tastecode://creatify-v1'

/** How the id of a message starts that was sent with Creatify on. The server keeps a message's
    id and not the marker, so the id says it when the message is sent again. */
export const CREATIFY_MESSAGE_PREFIX = 'local:creatify:'
