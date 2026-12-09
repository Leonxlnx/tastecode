/**
 * Messages between the window and the host process. They cross a MessagePort as structured
 * clones, and both ends are ours, so there is no runtime schema check on this hot path.
 */
import type { AgentExtras, AgentsStateExtras } from './agents-extra'
import type { ChatDraftMessage, ChatQuestionExtras } from './answers-extra'
import type { AgentsSetupClientMessage, AgentsSetupHostMessage } from './agentset-extra'
import type { ChatCan, ChatSendExtras } from './chat-extra'
import type { ImageClientMessage, ImageHostMessage } from './image-extra'
import type { PhoneClientMessage, PhoneHostMessage } from './phone-extra'
import type { RepoClientMessage, RepoHostMessage } from './git-extra'
import type { McpExtraClientMessage, McpExtraHostMessage } from './mcp-extra'
import type { ChatHelper, HelpersClientMessage, HelpersHostMessage } from './helpers-extra'
import type { PrClientMessage, PrHostMessage } from './pr-extra'
import type { ChatWhere, WorkspaceClientMessage, WorkspaceHostMessage } from './workspace-extra'
import type { QueueClientMessage, QueueHostMessage } from './queue-extra'
import type { RestoreClientMessage, RestoreHostMessage } from './restore-extra'
import type {
  ChatPlacesClientMessage,
  ChatSummaryPlaces,
  PlacesClientMessage,
  PlacesHostMessage,
} from './places-extra'
import type { AgentBrowserClientMessage, AgentBrowserHostMessage } from './browser-extra'
import type { DevicesClientMessage, DevicesHostMessage } from './devices-extra'
import type { ChatActivity, ShellClientMessage, ShellHostMessage } from './shell-extra'
import type { FeedbackClientMessage, FeedbackHostMessage } from './feedback-extra'
import type { UsageClientMessage, UsageHostMessage } from './usage-extra'
import type { ComposerClientMessage, ComposerHostMessage } from './composer-extra'

export * from './agents-extra'
export * from './agentset-extra'
export * from './answers-extra'
export * from './browser-extra'
export * from './chat-extra'
export * from './image-extra'
export * from './phone-extra'
export * from './git-extra'
export * from './mcp-extra'
export * from './helpers-extra'
export * from './pr-extra'
export * from './workspace-extra'
export * from './queue-extra'
export * from './restore-extra'
export * from './places-extra'
export * from './devices-extra'
export * from './shell-extra'
export * from './feedback-extra'
export * from './usage-extra'
export * from './composer-extra'

/** Window → host. */
export type ClientMessage =
  | { type: 'pty.open'; id: string; cols: number; rows: number; cwd?: string }
  | { type: 'pty.input'; id: string; data: string }
  | { type: 'pty.resize'; id: string; cols: number; rows: number }
  | { type: 'pty.close'; id: string }
  /** Read a folder's git state: its current branch and local branches. */
  | { type: 'git.read'; id: string; path: string }
  /** A folder's entries, for the right panel's Files. */
  | { type: 'fs.list'; id: string; path: string }
  /** Every file under a folder, for Files' Go to file: git's (tracked, and new ones it
      doesn't ignore), or outside a repository a walk that skips dependency and build
      folders. Answered by `fs.all`. */
  | { type: 'fs.files'; id: string; path: string }
  /** A file to show: its text, or an image's bytes. */
  | { type: 'fs.read'; id: string; path: string }
  /** Saves a file's text. `mtime`: what it was when read; if it has changed on disk since,
      nothing is written and the answer says `changed`. */
  | { type: 'fs.write'; id: string; path: string; text: string; mtime?: number }
  /** Makes an empty file or a folder; never over something already there. */
  | { type: 'fs.create'; id: string; path: string; dir: boolean }
  /** Renames or moves a file or folder; never over something already there. */
  | { type: 'fs.rename'; id: string; from: string; to: string }
  /** Copies a file or folder (Duplicate); never over something already there. */
  | { type: 'fs.copy'; id: string; from: string; to: string }
  /** A folder's uncommitted changes, against the last commit (Changes). */
  | { type: 'git.status'; id: string; path: string }
  /** One changed file's diff. `root` is the repository's top folder (`git.changes`). */
  | { type: 'git.diff'; id: string; root: string; change: Change }
  /** Servers listening on this machine, for the browser's start page. */
  | { type: 'ports.list'; id: string }
  /** The iOS simulators (macOS with Xcode). */
  | { type: 'sim.list'; id: string }
  /** Boots a simulator, or shuts it down. */
  | { type: 'sim.power'; id: string; udid: string; on: boolean }
  /** Makes a simulator of a device type Xcode has (`type`: its identifier), on the newest
      iOS that runs it. Answered by sim.done with its `udid`. */
  | { type: 'sim.create'; id: string; deviceType: string; name: string }
  /** Brings up Apple's Simulator app on this device. */
  | { type: 'sim.open'; udid: string }
  /** Streams a booted simulator's screen as `sim.frame`s, or stops (null). */
  | { type: 'sim.watch'; udid: string | null }
  /** Does something to a simulator (`name`: its name, for the files it saves). Answered by
      sim.done; a screenshot or a recording stopped with the file's `path` (and a
      screenshot's PNG as `data`). */
  | { type: 'sim.do'; id: string; udid: string; name: string; action: SimAction }
  /** A booted simulator's settings, answered by sim.state. */
  | { type: 'sim.settings'; id: string; udid: string }
  /** A touch, a key, text or a hardware button for a booted simulator. Not answered: the
      screen shows it. The first one to a device is followed by `sim.inputs`. */
  | { type: 'sim.input'; udid: string; input: SimInput }
  /** Start hearing about the agents: answered with `agents.state` at once, and again on
      every change, until the window goes. */
  | { type: 'agents.watch' }
  /** Read sign-ins and limits again: the window came to the front, or `now`, you asked. */
  | { type: 'agents.refresh'; now?: boolean }
  /** Another account of an agent: it gets a folder of its own and its sign-in starts. */
  | { type: 'agents.add'; agent: AgentId }
  /** Forgets an added account and deletes its folder (never the agent's own account). */
  | { type: 'agents.remove'; agent: AgentId; account: string }
  /** Use this account from now on: your choice, which a limit only moves away from. */
  | { type: 'agents.use'; agent: AgentId; account: string }
  /** Sign an account in: the agent's own page opens in the browser. */
  | { type: 'agents.signIn'; agent: AgentId; account: string }
  | { type: 'agents.cancelSignIn'; agent: AgentId; account: string }
  /** Sign an added account out (the agent's own account is signed out in the agent). */
  | { type: 'agents.signOut'; agent: AgentId; account: string }
  /** Start hearing about the chats: answered with `chat.list` at once and on every change. */
  | { type: 'chat.watch' }
  /** A chat to show: answered with `chat.history`, then `chat.events` as it goes on. */
  | { type: 'chat.open'; chat: string }
  /** More of a long chat's earlier turns (`ChatInfo.older`), or with `all` every one of them
      (to find in them): answered with `chat.history`, the chat with those turns before what
      was there. */
  | { type: 'chat.older'; chat: string; all?: boolean }
  /** A message for a chat's agent. A chat the host doesn't know yet is made (the window
      names it, so it can show it at once): `cwd` is the folder it works in, or empty for a
      chat with no folder, which the host gives one of its own. Sent while a turn is under
      way, it waits its turn. With `edit` (an earlier message of yours, by its id) it takes
      that message's place: the chat goes back to just before it and carries on from there
      with this one. Only while nothing is under way, and where the agent can go back to
      (the chat's start, or the end of a turn that has a `point`); refused, the chat is
      sent again as it stands (`chat.history`). */
  | ({
      type: 'chat.send'
      chat: string
      parts: ChatPart[]
      setup: ChatSetup
      cwd?: string
      edit?: string
      /** A new chat's kind, if it isn't one of the sidebar's. */
      kind?: ChatKind
      /** Where a new chat works: its folder, or a private checkout of it. */
      where?: ChatWhere
      /** Sent while a turn runs: handed to the agent now, into that turn, where the chat
          can (`chat.queue`'s `steer`); else it waits its turn. */
      steer?: boolean
      /** A new chat that carries on an earlier one (its id): the earlier chat's conversation
          goes along as context, and the earlier chat stays as it was. */
      from?: string
    } & ChatSendExtras)
  /** A new chat (`to`: its id, which the window names so it can show it at once) that
      starts as a copy of `chat` up to a point: just `before` one of your messages, or just
      `after` a turn's end. It works in the same folder, on a copy of the agent's
      conversation up to there, and what's said in it stays out of the original. */
  | { type: 'chat.fork'; chat: string; to: string; before?: string; after?: string }
  /** Stops the turn under way. */
  | { type: 'chat.stop'; chat: string }
  /** Your answer to what the agent asked (`item`: the tool call's or the question's id):
      may it use the tool (`always`: and not ask again for this kind of thing in this
      chat), or the options you picked, by question. */
  | {
      type: 'chat.answer'
      chat: string
      item: string
      allow: boolean
      always?: boolean
      answers?: Record<string, string>
    }
  /** How the chat runs from now on. The permissions change at once, mid-turn too; the
      model and effort with the next message. */
  | { type: 'chat.setup'; chat: string; setup: Partial<ChatSetup> }
  /** Puts an end-of-turn box away. */
  | { type: 'chat.dismiss'; chat: string; item: string }
  | { type: 'chat.rename'; chat: string; title: string }
  | { type: 'chat.read'; chat: string; unread: boolean }
  /** Forgets a chat: its agent is stopped and what Yolren kept of it goes. */
  | { type: 'chat.delete'; chat: string }
  /** The slash commands Claude Code offers in a folder (empty: a chat with no folder):
      answered with `chat.commands`. */
  | { type: 'chat.commands'; cwd: string }
  /** Search's messages: your messages and the agents' replies in every chat that have all of
      the words, answered with `chat.found`. */
  | { type: 'chat.search'; id: string; query: string }
  /** Opens a page (https only) in your browser: a link in a chat. */
  | { type: 'link.open'; url: string }
  /** The MCP servers Claude Code connects to in a folder (empty: none of its own), with how
      each is doing: answered with `mcp.list`. */
  | { type: 'mcp.list'; cwd: string }
  /** Adds an MCP server through Claude Code's own `claude mcp add`: a command it starts
      (`stdio`, the command line in `target`) or an address it calls (`http`). */
  | {
      type: 'mcp.add'
      id: string
      cwd: string
      name: string
      scope: McpScope
      transport: 'stdio' | 'http'
      target: string
    }
  /** Removes one (`claude mcp remove`). */
  | { type: 'mcp.remove'; id: string; cwd: string; name: string; scope: McpScope }
  /** The skills and commands Claude Code finds for a folder, yours and the folder's. */
  | { type: 'skills.list'; cwd: string }
  /** Makes a skill: its folder with a SKILL.md to fill in. */
  | {
      type: 'skills.create'
      id: string
      cwd: string
      where: 'user' | 'project'
      name: string
      description: string
    }
  /** Your pull requests on GitHub (yours and those waiting for your review), through the gh
      CLI; `folders` are the opened folders, to match each to its repository. */
  | { type: 'prs.list'; folders: string[] }
  /** Checks a pull request's branch out in a folder (`gh pr checkout`). */
  | { type: 'prs.checkout'; id: string; cwd: string; repo: string; number: number }
  /** What a pull request's page shows beyond its row: its description, checks, reviews and
      files (one GraphQL read through gh). */
  | { type: 'prs.detail'; id: string; repo: string; number: number }
  /** Whether the GitHub CLI is installed and who it's signed in as (answered `github.status`). */
  | { type: 'github.status' }
  /** Signs gh in on GitHub's own page (`gh auth login --web`): answered `github.signin` as it
      goes, the one-time code to type there first. One at a time; `github.cancel` stops it. */
  | { type: 'github.signin' }
  | { type: 'github.cancel' }
  /** Makes another of gh's accounts on github.com the one it uses (`gh auth switch`). */
  | { type: 'github.switch'; id: string; login: string }
  /** Where new projects go, unless you pick another folder. */
  | { type: 'project.where' }
  /** A new project: a folder made in `parent`, git set up in it if `git`. */
  | { type: 'project.create'; id: string; parent: string; name: string; git: boolean }
  /** A project cloned from a repository into `parent` (`name`: its folder, else the repo's). */
  | { type: 'project.clone'; id: string; parent: string; url: string; name?: string }
  | ImageClientMessage
  | PhoneClientMessage
  | RepoClientMessage
  | McpExtraClientMessage
  | WorkspaceClientMessage
  | PrClientMessage
  | QueueClientMessage
  | RestoreClientMessage
  | PlacesClientMessage
  | ChatPlacesClientMessage
  | ShellClientMessage
  | HelpersClientMessage
  | UsageClientMessage
  | FeedbackClientMessage
  | ComposerClientMessage
  | AgentsSetupClientMessage
  | AgentBrowserClientMessage
  | DevicesClientMessage

/** Host → window. */
export type HostMessage =
  | { type: 'ready'; platform: string; shell: string }
  | { type: 'pty.data'; id: string; data: string }
  | { type: 'pty.exit'; id: string; code: number }
  /**
   * A folder's git state, answering `git.read` (same id). `display` is its path for people
   * (the home folder as ~). Not a git repository, or no git: `branch` null, `branches` empty.
   */
  | {
      type: 'git.info'
      id: string
      path: string
      display: string
      branch: string | null
      branches: string[]
    }
  /** A folder's entries, answering `fs.list`: folders first, then files, by name. */
  | { type: 'fs.entries'; id: string; path: string; entries: FileEntry[]; error?: string }
  /** Every file under a folder, answering `fs.files`: paths from that folder, `/`
      between parts; `truncated` past a cap. */
  | { type: 'fs.all'; id: string; path: string; files: string[]; truncated?: boolean }
  /**
   * A file, answering `fs.read`. text: `text` (cut short past a few hundred KB:
   * `truncated`). image: its bytes and type. binary or missing: nothing to show.
   */
  | {
      type: 'fs.file'
      id: string
      path: string
      kind: 'text' | 'image' | 'binary' | 'missing'
      size: number
      text?: string
      truncated?: boolean
      data?: Uint8Array
      mime?: string
      /** When it last changed (ms), for fs.write to check against. */
      mtime?: number
    }
  /**
   * The answer to fs.write, fs.create, fs.rename and fs.copy. Not done: `error` says why,
   * `changed` (fs.write: it changed on disk since it was read) or `exists` among them.
   */
  | { type: 'fs.done'; id: string; ok: boolean; error?: string; mtime?: number }
  /**
   * A folder's uncommitted changes, answering `git.status`. Not a repository: `repo` false.
   * Paths are from the repository's top folder, `root`.
   */
  | {
      type: 'git.changes'
      id: string
      repo: boolean
      root: string
      branch: string | null
      files: Change[]
    }
  /** A file's unified diff, answering `git.diff`; null for a binary file. */
  | { type: 'git.patch'; id: string; patch: string | null; truncated?: boolean }
  /** Servers listening on this machine, answering `ports.list`, by port. */
  | { type: 'ports.info'; id: string; ports: { port: number; command: string }[] }
  /** The simulators, answering `sim.list`. No Xcode (or not macOS): `available` false. */
  /** `addable`: device types worth offering that have no simulator yet (iPhone Duo). */
  | {
      type: 'sim.devices'
      id: string
      available: boolean
      devices: SimDevice[]
      addable?: { id: string; name: string }[]
      /** "Xcode 27.0". */
      xcode?: string
    }
  /** A simulator booted or shut down, answering `sim.power` (and `sim.create`, `sim.do`). */
  | {
      type: 'sim.done'
      id: string
      ok: boolean
      error?: string
      udid?: string
      path?: string
      data?: Uint8Array
    }
  /** A simulator's settings, answering `sim.settings`. */
  | ({ type: 'sim.state'; id: string } & SimSettings)
  /** A frame of a watched simulator's screen. */
  | { type: 'sim.frame'; udid: string; data: Uint8Array; mime: string }
  /** Whether a simulator takes input, told after the first `sim.input` to it (and again if
      that changes): no, with why, when this Xcode has nothing to send it through. */
  | { type: 'sim.inputs'; udid: string; ok: boolean; error?: string }
  /** The agents, their accounts and limits as the host knows them now (`agents.watch`). */
  | ({ type: 'agents.state'; agents: Agent[] } & AgentsStateExtras)
  /** Every chat, newest first. */
  | { type: 'chat.list'; chats: ChatSummary[] }
  | { type: 'chat.found'; id: string; hits: ChatHit[] }
  /** A folder's slash commands, answering `chat.commands` (none, when they can't be read). */
  | { type: 'chat.commands'; cwd: string; commands: ChatCommand[] }
  /** A chat as it stands. `missing`: the host has no such chat. */
  | { type: 'chat.history'; chat: string; items: ChatItem[]; info: ChatInfo; missing?: boolean }
  /** What happened in a chat since, in order, a few at a time. */
  | { type: 'chat.events'; chat: string; events: ChatEvent[] }
  | ChatDraftMessage
  /** A folder's MCP servers (`error`: Claude Code couldn't be asked). */
  | { type: 'mcp.list'; cwd: string; servers: McpServer[]; error?: string }
  /** An MCP server added or removed, or why not. */
  | { type: 'mcp.done'; id: string; ok: boolean; error?: string }
  | { type: 'skills.list'; cwd: string; skills: Skill[] }
  /** A skill made: its SKILL.md. */
  | { type: 'skills.created'; id: string; path?: string; error?: string }
  /** Your pull requests, or why they can't be read: gh isn't installed or isn't signed in. */
  | {
      type: 'prs.list'
      state: 'ok' | 'no-gh' | 'signed-out' | 'failed'
      prs: PullRequest[]
      login?: string
      error?: string
    }
  | { type: 'prs.done'; id: string; ok: boolean; error?: string }
  | { type: 'prs.detail'; id: string; detail?: PullRequestDetail; error?: string }
  | ({ type: 'github.status' } & GitHubStatus)
  /** A sign-in going on: the code to type on GitHub's page (`code`, with the page), then done
      or failed. */
  | {
      type: 'github.signin'
      step: 'starting' | 'code' | 'done' | 'failed'
      code?: string
      url?: string
      error?: string
    }
  | { type: 'github.done'; id: string; ok: boolean; error?: string }
  | { type: 'project.where'; path: string }
  /** A project made or cloned: its folder, or why not. */
  | { type: 'project.made'; id: string; path?: string; error?: string }
  | ImageHostMessage
  | PhoneHostMessage
  | RepoHostMessage
  | McpExtraHostMessage
  | WorkspaceHostMessage
  | PrHostMessage
  | QueueHostMessage
  | RestoreHostMessage
  | PlacesHostMessage
  | ShellHostMessage
  | HelpersHostMessage
  | UsageHostMessage
  | FeedbackHostMessage
  | ComposerHostMessage
  | AgentsSetupHostMessage
  | AgentBrowserHostMessage
  | DevicesHostMessage

/** The coding agents Yolren connects: each is a command-line tool with its own sign-in. On
    TasteCode's server it names a source: a provider (`codex`, `claude-code`), one of a
    provider's agents (`acp:<agent>`) or an API connection (`api:<connection>`). */
export type AgentId = string

/** One of a plan's limits: how much of a window is used and when the window starts over. */
export type AgentLimit = {
  /** The agent's own name for the window (`five_hour`, `seven_day`, `codex:primary`). */
  id: string
  label: string
  /** 0 to 100. */
  percent: number
  /** When it starts over (ms). */
  resetsAt?: number
  /** The short window (5 hours), the week, one model's own week, or anything else. */
  kind: 'session' | 'week' | 'model' | 'other'
}

/**
 * Where an account stands: `ready` takes work; `held` is out until `until` (its short
 * window is full); `spent` has used its week (back at `until`); `unknown` has no limits read
 * yet; `off` is signed out.
 */
export type AgentStanding = 'ready' | 'held' | 'spent' | 'unknown' | 'off'

export type AgentAccount = {
  id: string
  /** The agent's own sign-in on this computer: never removed or signed out from Yolren. */
  builtIn: boolean
  /** null: not read yet, or the agent gave no answer. */
  signedIn: boolean | null
  email?: string
  plan?: string
  org?: string
  /** Billed by use (an API key, a cloud provider): no plan limits. */
  metered?: boolean
  limits: AgentLimit[]
  /** When the limits were last read (ms). */
  readAt?: number
  standing: AgentStanding
  /** When a held or spent account is back (ms), when known. */
  until?: number
  /** A sign-in under way: `starting`, then `browser` once its page is open. */
  signingIn?: 'starting' | 'browser'
  /** What went wrong last (a sign-in that failed, an agent that didn't answer). */
  problem?: string
}

export type Agent = {
  id: AgentId
  name: string
  /** null: still looking for it. */
  installed: boolean | null
  version?: string
  /** The account work goes to now, and the one you chose (the same: work never moves to
      another account at a limit). */
  active: string
  chosen: string
  accounts: AgentAccount[]
  /** The last time the account in use changed by itself: it was signed out. */
  moved?: {
    at: number
    from: string
    to: string
    why: 'signedOut'
  }
} & AgentExtras

/* ---------- Chats ---------- */

/** What the agent may do without asking: ask before edits and runs, edit without asking,
    have a reviewer decide, or never ask. */
export type ChatMode = 'ask' | 'auto' | 'review' | 'full'
/** One of the levels the chat's model offers (`AgentModel.efforts`); empty: its default. */
export type ChatEffort = string

/** How a chat runs: whose agent, which of its models (as the agent names it), how hard it
    thinks, and what it may do unasked. */
export type ChatSetup = {
  agent: AgentId
  model: string
  effort: ChatEffort
  mode: ChatMode
  /** Whether the agent may stop to ask you something (AskUserQuestion). Off, its questions
      are turned away and it's told to decide for itself. None: it may. */
  questions?: boolean
  /** The tier the model is served on (one of its `AgentModel.tiers`); none: its own. */
  tier?: string
}

/** A message as it's sent, in order: text, and each attachment where it sits in the text. */
export type ChatPart =
  | { text: string }
  /** `data`: the image, base64. `thumb`: a small preview (a data URL) kept with the chat. */
  | { image: { name: string; mime: string; data: string; thumb?: string } }
  /** A file by its path, or (one with none: pasted) by its text. */
  | { file: { name: string; path?: string; text?: string } }

/** A slash command, as Claude Code lists it: typed as `/name` and its arguments, sent as the
    message. `hint`: what it takes; `own`: the folder's or yours, not built in. */
export type ChatCommand = { name: string; description: string; hint?: string; own?: boolean }

/** idle: nothing under way. running: the agent is working. waiting: it needs you (a
    permission, a question). failed: its last turn ended on an error. */
export type ChatState = 'idle' | 'running' | 'waiting' | 'failed'

/** A chat that isn't one of the sidebar's: a side chat, or the Files editor's agent. */
export type ChatKind = 'side' | 'inline'

export type ChatSummary = {
  id: string
  title: string
  /** The folder it works in; empty for a chat with no folder. */
  cwd: string
  /** The branch that folder was on when the chat last ran. */
  branch?: string
  agent: AgentId
  created: number
  updated: number
  state: ChatState
  /** Something happened in it that you haven't looked at. */
  unread: boolean
  /** Not one of the sidebar's chats. */
  kind?: ChatKind
  /** What it's doing, finer than `state`, for the desktop shell's signals. */
  activity?: ChatActivity
  /** For a chat with no folder: the folder Yolren keeps for it to work in, once made (the
      right panel's Files, Changes and Terminal show it). */
  work?: string
} & ChatSummaryPlaces

/** A message search found: the chat, the item, whose words, and the words around the match. */
export type ChatHit = { chat: string; item: string; who: 'you' | 'agent'; text: string }

/** Where an MCP server is set: for you everywhere, the folder's shared `.mcp.json`, or the
    folder for you alone. */
export type McpScope = 'user' | 'project' | 'local'

/** An MCP server as Claude Code reports it. `scope` also names where servers you can't
    change here come from (a plugin, claude.ai, your organization). `detail`: what it runs
    or calls, cut to the command's name or the address's host (the rest can hold tokens). */
export type McpServer = {
  name: string
  scope: McpScope | 'plugin' | 'claude.ai' | 'managed' | 'other'
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled'
  transport?: 'stdio' | 'http' | 'sse' | 'other'
  detail?: string
  error?: string
  tools?: number
}

/** A skill (a folder with a SKILL.md) or a command (a .md file), yours or the folder's. */
export type Skill = {
  name: string
  description: string
  /** The skill's folder, or the command's file. */
  path: string
  where: 'user' | 'project'
  kind: 'skill' | 'command'
}

/** A pull request on GitHub, as the pull requests page lists it. */
export type PullRequest = {
  url: string
  number: number
  title: string
  /** owner/name */
  repo: string
  author: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  updated: number
  branch: string
  base: string
  added: number
  removed: number
  review: 'approved' | 'changes' | 'required' | ''
  checks: 'passing' | 'failing' | 'pending' | ''
  /** Opened by you. */
  mine: boolean
  /** Waiting for your review. */
  reviewing: boolean
  /** One of the opened folders that's a checkout of its repository. */
  folder?: string
  /** Its author's picture (https, GitHub's avatars only). */
  avatar?: string
}

/** A check on a pull request's last commit: a workflow's job or a commit status. */
export type PullRequestCheck = {
  name: string
  /** The workflow it's a job of. */
  workflow?: string
  state: 'passing' | 'failing' | 'pending' | 'skipped'
  /** Its page (https only). */
  url?: string
  /** How long it ran, in ms, once it's done. */
  took?: number
}

/** What a pull request's page shows beyond its row. */
export type PullRequestDetail = {
  url: string
  /** Its description, Markdown, with HTML comments and tags taken out; cut at 20,000. */
  body: string
  created: number
  commits: number
  comments: number
  /** Files changed in all; `files` holds the first 100. */
  changed: number
  files: {
    path: string
    added: number
    removed: number
    kind: 'added' | 'removed' | 'renamed' | 'changed'
  }[]
  labels: string[]
  mergeable: 'yes' | 'conflicts' | 'unknown'
  checks: PullRequestCheck[]
  /** Each reviewer's latest word, then those asked who haven't answered (`requested`). */
  reviews: {
    who: string
    avatar?: string
    state: 'approved' | 'changes' | 'commented' | 'requested' | 'dismissed'
  }[]
}

/** One of gh's sign-ins on github.com (never its token: gh keeps that). */
export type GitHubAccount = { login: string; active: boolean; ok: boolean }

/** The GitHub CLI: installed or not, and who it's signed in as. */
export type GitHubStatus = {
  state: 'ok' | 'no-gh' | 'signed-out' | 'failed'
  version?: string
  accounts: GitHubAccount[]
  /** The account in use: its name and picture. */
  name?: string
  avatar?: string
  error?: string
}

/** A file the agent changed, with how many lines went in and out. */
export type ChatFile = { path: string; added: number; removed: number; created?: boolean }
/** A piece of a change: lines starting with a space (kept), + or -. */
export type ChatHunk = { oldStart: number; newStart: number; lines: string[] }
export type ChatTask = { text: string; state: 'pending' | 'running' | 'done' }
/** What a tool call does, for how its row is drawn. */
export type ChatToolKind = 'read' | 'edit' | 'run' | 'search' | 'web' | 'agent' | 'other'

export type ChatQuestion = {
  question: string
  header?: string
  /** More than one option can be picked. */
  multi: boolean
  options: { label: string; detail?: string }[]
} & ChatQuestionExtras

/** One thing in a chat, in the order it happened. An item sent again (same id) replaces
    the one before: a tool finishing, an ask answered. */
export type ChatItem =
  | {
      id: string
      kind: 'user'
      at: number
      /** An image's `path`: where it was saved on the computer the chat runs on, which
          `chat.image` reads it from. */
      parts: (
        { text: string } | { image: string; thumb?: string; path?: string } | { file: string }
      )[]
      /** Sent while a turn was under way: it goes to the agent when that ends. */
      queued?: boolean
    }
  /** What the agent wrote (Markdown). `live`: still being written. */
  | { id: string; kind: 'text'; text: string; live?: boolean }
  | { id: string; kind: 'thinking'; live?: boolean; ms?: number }
  | {
      id: string
      kind: 'tool'
      tool: ChatToolKind
      /** The tool as the agent names it. */
      name: string
      /** What it did, short ("Read", "Ran", "Edited"), and what to ("panel.ts", a command). */
      title: string
      detail?: string
      /** asking: it needs your say before it runs (answered with `chat.answer`). */
      state: 'running' | 'asking' | 'done' | 'failed' | 'denied'
      /** While asking: what "don't ask again" would cover, when that can be offered. */
      always?: string
      /** What it printed: the first of it, `cut` when there was more. */
      output?: string
      cut?: boolean
      /** An edit: the file, and the change itself (while asking, the change it wants). */
      file?: ChatFile
      hunks?: ChatHunk[]
      /** A helper agent's call: the call that started the helper. */
      parent?: string
      /** A helper agent's call: the helper, as it stands. */
      helper?: ChatHelper
    }
  | {
      id: string
      kind: 'question'
      questions: ChatQuestion[]
      state: 'open' | 'answered' | 'skipped'
      answers?: Record<string, string>
    }
  /** Something Yolren says: an account switched, the agent couldn't start. */
  | { id: string; kind: 'notice'; text: string; tone?: 'warn' }
  /** The end-of-turn box: where things stand, and maybe one question with its replies. */
  | { id: string; kind: 'wrap'; recap: string; ask?: string; replies?: string[]; closed?: boolean }
  /** A turn's end: how it went, how long it took, what it changed. */
  | {
      id: string
      kind: 'turn'
      state: 'done' | 'stopped' | 'failed'
      ms: number
      /** What the agent wrote and thought, in tokens. */
      tokens?: number
      files: ChatFile[]
      error?: string
      /** Where the agent's conversation stood as the turn ended (the agent's own id for its
          last message): the chat can go back to there, or be forked from there. Only a
          turn that ended well has one. */
      point?: string
    }

/** What's known about a chat beside its messages. */
export type ChatInfo = {
  setup: ChatSetup
  /** The account its agent runs on (an id in `agents.state`). */
  account?: string
  /** The agent's own name for the conversation. */
  session?: string
  /** The model as the agent reports it. */
  model?: string
  /** What it's doing right now, in a few words. */
  doing?: string
  /** When the turn under way began. */
  since?: number
  /** Its plan, as it keeps it. */
  tasks: ChatTask[]
  /** Every file it changed, over all its turns. */
  files: ChatFile[]
  turns: number
  /** How long it has worked, in ms, over all its turns. */
  worked: number
  tokens: { in: number; out: number; cached: number }
  /** What the agent says it cost (a plan pays nothing extra for it). */
  cost: number
  /** How full its context is. */
  context?: { used: number; max: number }
  /** A pull request it opened. */
  pr?: { url: string; number: number }
  /** What this chat's agent can't do here, so the controls for it stay away. */
  can?: ChatCan
  /** The chat has earlier turns that aren't here yet (a long chat comes newest turns
      first): `chat.older` asks for more of them. */
  older?: boolean
}

export type ChatEvent =
  /** A new item, or one that replaces the item with its id. */
  | { item: ChatItem }
  /** More of a text item's text. */
  | { add: string; text: string }
  | { info: Partial<ChatInfo> }

/** What can be done to a simulator (`sim.do`). Screenshots and recordings are saved to
    the Desktop, as Apple's Simulator saves them. */
export type SimAction =
  | { kind: 'screenshot' }
  | { kind: 'record'; on: boolean }
  | { kind: 'appearance'; value: 'light' | 'dark' }
  | { kind: 'contrast'; on: boolean }
  /** A content size category, as simctl names them ("large" is the default). */
  | { kind: 'textSize'; value: string }
  /** The status bar as in Apple's pictures (9:41, full bars and battery), or as it is. */
  | { kind: 'statusBar'; clean: boolean }
  | { kind: 'location'; at: { lat: number; lon: number } | null }
  | { kind: 'openUrl'; url: string }
  /** Photos and videos into its library (absolute paths). */
  | { kind: 'addMedia'; paths: string[] }
  /** Its apps, data and settings wiped (shut down for it, and booted again if it was). */
  | { kind: 'erase' }

/**
 * Input for a simulator (`sim.input`). A touch's point is 0 to 1 across and down the screen
 * as it's streamed; `edge` marks one that started on the screen's edge, as a system gesture
 * does (swiping up from the bottom goes home). A key is a USB HID keyboard usage, pressed
 * and let go with `mods` held (bits: 1 shift, 2 control, 4 option, 8 command). Text is typed
 * as keys on a US keyboard, and what has no key there is pasted in; `paste` puts text on the
 * device's clipboard and pastes it. `warm` says input is likely soon (the pointer is over the
 * screen), so the host gets its connection to the device ready ahead of the press.
 */
export type SimInput =
  | {
      kind: 'touch'
      phase: 'down' | 'move' | 'up'
      x: number
      y: number
      edge?: 'top' | 'left' | 'bottom' | 'right'
    }
  | { kind: 'key'; usage: number; mods?: number }
  | { kind: 'text'; text: string }
  | { kind: 'paste'; text: string }
  | { kind: 'button'; name: 'home' | 'lock' }
  | { kind: 'warm' }

/** A booted simulator's settings; null where it can't say. */
export type SimSettings = {
  appearance: 'light' | 'dark' | null
  contrast: boolean | null
  textSize: string | null
  /** A status bar override is in place. */
  cleanStatusBar: boolean
  recording: boolean
}

/** A folder's entry. `ignored`: git ignores it (node_modules, dist), so it's shown quieter. */
export type FileEntry = { name: string; dir: boolean; ignored: boolean }

/** What happened to a file since the last commit; untracked is new and not yet added. */
export type ChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'

/** A changed file: its path (from the repository's top), lines added and removed. */
export type Change = {
  file: string
  /** A renamed file's old path. */
  from?: string
  status: ChangeStatus
  added: number
  removed: number
  binary?: boolean
}

/** An iOS simulator. `runtime` for people ("iOS 27.0"); `state` is simctl's (Booted, Shutdown…). */
export type SimDevice = { udid: string; name: string; runtime: string; state: string }

/**
 * What the OS draws behind the transparent parts of the page (the sidebar):
 * glass = macOS 26+ Liquid Glass, vibrancy = older macOS, acrylic = Windows 11,
 * none = the page paints a solid colour itself (Linux, Windows 10).
 */
export type WindowMaterial = 'glass' | 'vibrancy' | 'acrylic' | 'none'

/** What the preload script exposes to the page as `window.yolren`. */
export type DesktopBridge = {
  platform: string
  material: WindowMaterial
  /** Ask for a direct MessagePort to the host; it arrives as a `yolren:host-port` window message. */
  connect(): void
  /** The system's folder picker: the folder chosen (an absolute path), or null if cancelled. */
  openFolder(): Promise<string | null>
  /** Called with whether the window is in full screen, on each change (and each load). */
  onFullScreen(listener: (full: boolean) => void): void
  /** Moves a file or folder to the system's Trash (the host can't: it's main's shell). */
  trash(path: string): Promise<boolean>
  /** Shows a file or folder in Finder (Explorer, the file manager). */
  reveal(path: string): void
  /** A dropped or picked file's absolute path ('' for one that isn't on disk). */
  pathForFile(file: File): string
  /** Opens the side chat in a small window of its own (or brings that window up). */
  popOut(): void
  /** Keeps the calling window above other apps' windows (the side chat's pin), or lets it go. */
  setPinned(pinned: boolean): void
  /** A system notification (main's, so it shows as the app's); `tag` comes back when it's
      pressed. */
  notify(note: { title: string; body: string; tag: string }): void
  /** Called with a notification's tag when it's pressed (the window is brought up first). */
  onNotificationClick(listener: (tag: string) => void): void
  /**
   * The window's own buttons, for the platforms where the page draws them (Windows and
   * Linux; macOS keeps its native ones).
   */
  frame: {
    minimize(): void
    /** Maximises the window, or restores it if it's maximised. */
    toggleMaximize(): void
    close(): void
    /**
     * Tells `listener` whether the window is maximised: now, and whenever that changes.
     * Returns a function that stops it.
     */
    onMaximized(listener: (maximized: boolean) => void): () => void
  }
  /** The page's zoom, 1 being 100%: read it and set it (the window's zoom keys). */
  zoom: {
    get(): number
    set(factor: number): void
  }
}
