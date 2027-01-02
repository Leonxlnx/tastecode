/**
 * Messages between the window and the host process. They cross a MessagePort as structured
 * clones, and both ends are ours, so there is no runtime schema check on this hot path.
 */
import type { AgentAccountExtras, AgentExtras, AgentsStateExtras } from './agents-extra'
import type { ChatDraftMessage, ChatDraftSentMessage, ChatQuestionExtras } from './answers-extra'
import type { AgentsSetupClientMessage, AgentsSetupHostMessage } from './agentset-extra'
import type {
  ChatCan,
  ChatQuestionRowExtras,
  ChatQuestionWaitHostMessage,
  ChatQuestionWaitMessage,
  ChatSendExtras,
  ChatInfoExtras,
  ChatNoticeExtras,
  ChatSetupExtras,
  ChatTextExtras,
} from './chat-extra'
import type { ImageClientMessage, ImageHostMessage } from './image-extra'
import type { VoiceMessageClientMessage, VoiceMessageHostMessage } from './voice-extra'
import type { PhoneClientMessage, PhoneHostMessage } from './phone-extra'
import type { RepoClientMessage, RepoHostMessage } from './git-extra'
import type { McpExtraClientMessage, McpExtraHostMessage } from './mcp-extra'
import type { ChatHelper, HelpersClientMessage, HelpersHostMessage } from './helpers-extra'
import type { PrClientMessage, PrHostMessage } from './pr-extra'
import type { ChecksClientMessage, ChecksHostMessage } from './checks-extra'
import type { ChatWhere, WorkspaceClientMessage, WorkspaceHostMessage } from './workspace-extra'
import type { QueueClientMessage, QueueHostMessage } from './queue-extra'
import type { RestoreClientMessage, RestoreHostMessage } from './restore-extra'
import type { ChatCheck, TurnCheckClientMessage, TurnCheckHostMessage } from './turn-check-extra'
import type { ChatUntil, UntilClientMessage } from './until-extra'
import type { ScriptsClientMessage, ScriptsHostMessage } from './scripts-extra'
import type { EditorsClientMessage, EditorsHostMessage } from './editors-extra'
import type { ReviewClientMessage, ReviewHostMessage } from './review-extra'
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
import type { ComputerClientMessage, ComputerHostMessage } from './computer-extra'
import type { OwnBrowserClientMessage, OwnBrowserHostMessage } from './own-browser-extra'
import type { ChangesClientMessage, ChangesExtras, PatchExtras } from './changes-extra'
import type { FoldersClientMessage, FoldersHostMessage } from './folders-extra'
import type { MemoriesClientMessage, MemoriesHostMessage } from './memories-extra'
import type { PromptsClientMessage, PromptsHostMessage } from './prompts-extra'
import type { SchedulesClientMessage, SchedulesHostMessage } from './schedules-extra'
import type { ProfileClientMessage, ProfileHostMessage } from './profile-extra'
import type { FleetAction, FleetAnswer, FleetState } from '@harness/contracts'
import type { ImportsClientMessage, ImportsHostMessage } from './imports-extra'
import type { BackgroundClientMessage, BackgroundHostMessage } from './background-extra'
import type { TasksClientMessage, TasksHostMessage } from './tasks-extra'
import type { ThemesClientMessage, ThemesHostMessage } from './themes-extra'
import type { ParallelClientMessage, ParallelHostMessage } from './parallel-extra'

export * from './agents-extra'
export * from './background-extra'
export * from './agentset-extra'
export * from './answers-extra'
export * from './browser-extra'
export * from './changes-extra'
export * from './chat-extra'
export * from './computer-extra'
export * from './own-browser-extra'
export * from './image-extra'
export * from './voice-extra'
export * from './imports-extra'
export * from './phone-extra'
export * from './git-extra'
export * from './mcp-extra'
export * from './helpers-extra'
export * from './pr-extra'
export * from './checks-extra'
export * from './workspace-extra'
export * from './queue-extra'
export * from './restore-extra'
export * from './turn-check-extra'
export * from './until-extra'
export * from './scripts-extra'
export * from './editors-extra'
export * from './review-extra'
export * from './places-extra'
export * from './devices-extra'
export * from './shell-extra'
export * from './feedback-extra'
export * from './usage-extra'
export * from './composer-extra'
export * from './folders-extra'
export * from './memories-extra'
export * from './prompts-extra'
export * from './schedules-extra'
export * from './tasks-extra'
export * from './themes-extra'
export * from './profile-extra'
export * from './parallel-extra'

/** Window → host. */
export type ClientMessage =
  /** `run`: a command line to run in place of a shell; the terminal ends with it. */
  | { type: 'pty.open'; id: string; cols: number; rows: number; cwd?: string; run?: string }
  | { type: 'pty.input'; id: string; data: string }
  | { type: 'pty.resize'; id: string; cols: number; rows: number }
  | { type: 'pty.close'; id: string }
  | { type: 'git.read'; id: string; path: string }
  /** `root`, in every `fs` message that has it: the folder that is open (empty: none), which the
      file is, or lies in. It may lie on a network share; a link in it that leads to another
      computer is not followed. */
  | { type: 'fs.list'; id: string; path: string; root: string }
  | { type: 'fs.files'; id: string; path: string }
  /** `since`: the `mtime` of the file the window has; the answer is `unchanged`, with no text,
      while the file still has it. */
  | { type: 'fs.read'; id: string; path: string; root: string; since?: number }
  | {
      type: 'fs.write'
      id: string
      path: string
      root: string
      text: string
      mtime?: number
      /** As `fs.file` gave it: the text is written back in the encoding it was read in. */
      encoding?: 'windows-1252'
    }
  | { type: 'fs.create'; id: string; path: string; root: string; dir: boolean }
  | { type: 'fs.rename'; id: string; from: string; to: string; root: string }
  | { type: 'fs.copy'; id: string; from: string; to: string; root: string }
  | { type: 'git.status'; id: string; path: string }
  | { type: 'git.diff'; id: string; root: string; change: Change }
  | { type: 'ports.list'; id: string }
  | { type: 'sim.list'; id: string }
  | { type: 'sim.power'; id: string; udid: string; on: boolean }
  | { type: 'sim.create'; id: string; deviceType: string; name: string }
  | { type: 'sim.open'; udid: string }
  | { type: 'sim.watch'; udid: string | null }
  | { type: 'sim.do'; id: string; udid: string; name: string; action: SimAction }
  | { type: 'sim.settings'; id: string; udid: string }
  | { type: 'sim.input'; udid: string; input: SimInput }
  | { type: 'agents.watch' }
  | { type: 'agents.refresh'; now?: boolean }
  /** Reads one account's plan limits: a view that shows them has none yet. */
  | { type: 'agents.readLimits'; agent: AgentId; account: string }
  | { type: 'agents.add'; agent: AgentId }
  | { type: 'agents.remove'; agent: AgentId; account: string }
  | { type: 'agents.use'; agent: AgentId; account: string }
  | { type: 'agents.signIn'; agent: AgentId; account: string }
  | { type: 'agents.cancelSignIn'; agent: AgentId; account: string }
  /** Keys typed into an account's sign-in terminal (`AgentAccount.signInTerminal`), as a
      terminal sends them. */
  | { type: 'agents.signInInput'; agent: AgentId; account: string; data: string }
  /** The size the window shows an account's sign-in terminal at. */
  | { type: 'agents.signInResize'; agent: AgentId; account: string; cols: number; rows: number }
  | { type: 'agents.signOut'; agent: AgentId; account: string }
  /** Spends one of an account's limit resets (`AgentAccount.resets`): only on the person's
      confirmed click, once per click. */
  | { type: 'agents.reset'; agent: AgentId; account: string }
  /** Opens the account's own agent at its limit-reset dialog in a terminal
      (`AgentAccount.resetInAgent`), for the person to read and confirm there: only on the
      person's own click. The app types nothing into it. */
  | { type: 'agents.openReset'; agent: AgentId; account: string }
  | { type: 'chat.watch' }
  /** With `ahead` nothing shows it yet (`chat.shown`): the pointer rests on its row, and it is
      read so the click finds it here. It stays unread. */
  | { type: 'chat.open'; chat: string; ahead?: boolean }
  /** More of a long chat's earlier turns (`ChatInfo.older`), or with `all` every one of them
      (to find in them): answered with `chat.history`, the chat with those turns before what
      was there. */
  | { type: 'chat.older'; chat: string; all?: boolean }
  /** The window let go of a chat out of sight: `chat.open` reads it again. With `crashed` (the
      server kept stopping while it was in front) nothing else does, also with a turn under way
      in it: not the reconnect either. */
  | { type: 'chat.close'; chat: string; crashed?: true }
  /** A row whose text came shortened (`more`) is opened: it's answered with the row again,
      whole. With `file`, `item` is a turn's line and one of its files is opened: every step of
      the turn that changed the file. */
  | { type: 'chat.whole'; chat: string; item: string; file?: string }
  /** Nothing on screen shows this open chat any more, or something does again. While its agent
      runs outside the app, only a chat that's shown is read again as it goes on. A chat counts
      as shown until this says otherwise. */
  | { type: 'chat.shown'; chat: string; shown: boolean }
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
  /** You began to write in this chat, which stands still: its agent can get ready for it. */
  | { type: 'chat.prepare'; chat: string }
  /** `keep`: a new chat whose agent still starts is made all the same, and only what was sent
      is stopped; otherwise its start is called off and the words go back to its box. */
  | { type: 'chat.stop'; chat: string; keep?: true }
  /** Sends a waiting message (`item`) now: the turn under way stops and it goes first. */
  | { type: 'chat.queued'; chat: string; item: string }
  /** Your answer to what the agent asked (`item`: the tool call's or the question's id):
      may it use the tool (`always`: and not ask again for this kind of thing in this
      chat), or the options you picked, by question. `ask`: a request's own id
      (`ChatWaiting.id`), for an answer given where the chat itself is not open; `item` is not
      read then. */
  | {
      type: 'chat.answer'
      chat: string
      item: string
      ask?: string
      allow: boolean
      always?: boolean
      answers?: Record<string, string>
    }
  | { type: 'chat.setup'; chat: string; setup: Partial<ChatSetup> }
  | { type: 'chat.dismiss'; chat: string; item: string }
  | { type: 'chat.rename'; chat: string; title: string }
  | { type: 'chat.read'; chat: string; unread: boolean }
  /** `quiet`: one of several deleted together. Turned down, `chat.deleted` says why (`why`) and no
      `engine.notice` does: the window says it once for all of them. */
  | { type: 'chat.delete'; chat: string; quiet?: true }
  | { type: 'chat.commands'; cwd: string; agent?: string; account?: string; chat?: string }
  | { type: 'chat.search'; id: string; query: string }
  /** Opens a page (https only) in your browser: a link in a chat. */
  | { type: 'link.open'; url: string }
  /** The MCP servers Claude Code connects to in a folder (empty: none of its own), with how
      each is doing: answered with `mcp.list`. */
  | { type: 'mcp.list'; cwd: string }
  | {
      type: 'mcp.add'
      id: string
      cwd: string
      name: string
      scope: McpScope
      transport: 'stdio' | 'http'
      target: string
    }
  | { type: 'mcp.remove'; id: string; cwd: string; name: string; scope: McpScope }
  | { type: 'skills.list'; cwd: string }
  | {
      type: 'skills.create'
      id: string
      cwd: string
      where: 'user' | 'project'
      name: string
      description: string
    }
  | { type: 'prs.list'; id: string; folders: string[] }
  | { type: 'prs.detail'; id: string; repo: string; number: number }
  | { type: 'github.status' }
  | { type: 'github.signin' }
  | { type: 'github.cancel' }
  | { type: 'github.switch'; id: string; login: string }
  | { type: 'project.where' }
  | { type: 'project.create'; id: string; parent: string; name: string; git: boolean }
  | { type: 'project.clone'; id: string; parent: string; url: string; name?: string }
  /** Calls off the project being made or cloned under that id: git ends and its folder goes. */
  | { type: 'project.cancel'; id: string }
  | ImageClientMessage
  | VoiceMessageClientMessage
  | PhoneClientMessage
  | RepoClientMessage
  | McpExtraClientMessage
  | WorkspaceClientMessage
  | PrClientMessage
  | ChecksClientMessage
  | QueueClientMessage
  | RestoreClientMessage
  | TurnCheckClientMessage
  | UntilClientMessage
  | ScriptsClientMessage
  | EditorsClientMessage
  | ReviewClientMessage
  | ChatQuestionWaitMessage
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
  | ComputerClientMessage
  | OwnBrowserClientMessage
  | FoldersClientMessage
  | MemoriesClientMessage
  | PromptsClientMessage
  | SchedulesClientMessage
  | ThemesClientMessage
  | ChangesClientMessage
  | ProfileClientMessage
  | ImportsClientMessage
  | { type: 'fleet.watch' }
  | { type: 'fleet.act'; id: string; action: FleetAction }
  | BackgroundClientMessage
  | TasksClientMessage
  | ParallelClientMessage

export type HostMessage =
  /** `windowsBuild`: the build of Windows, which a terminal's screen has to know. */
  | { type: 'ready'; platform: string; shell: string; windowsBuild?: number }
  | { type: 'pty.data'; id: string; data: string }
  | { type: 'pty.exit'; id: string; code: number }
  | {
      type: 'git.info'
      id: string
      path: string
      display: string
      branch: string | null
      branches: string[]
    }
  | { type: 'fs.entries'; id: string; path: string; entries: FileEntry[]; error?: string }
  | { type: 'fs.all'; id: string; path: string; files: string[]; truncated?: boolean }
  | {
      type: 'fs.file'
      id: string
      path: string
      kind: 'text' | 'image' | 'binary' | 'missing'
      /** With `missing`, for a file that is there but could not be read: another program holds
          it, this user may not read it, or the disk gave an error. */
      why?: 'locked' | 'denied' | 'failed'
      unchanged?: true
      size: number
      text?: string
      truncated?: boolean
      data?: Uint8Array
      mime?: string
      mtime?: number
      /** The text isn't UTF-8 and was read as this. */
      encoding?: 'windows-1252'
    }
  | { type: 'fs.done'; id: string; ok: boolean; error?: string; mtime?: number }
  | ({
      type: 'git.changes'
      id: string
      repo: boolean
      root: string
      branch: string | null
      files: Change[]
    } & ChangesExtras)
  | ({ type: 'git.patch'; id: string; patch: string | null; truncated?: boolean } & PatchExtras)
  | { type: 'ports.info'; id: string; ports: { port: number; command: string }[] }
  | {
      type: 'sim.devices'
      id: string
      available: boolean
      devices: SimDevice[]
      addable?: { id: string; name: string }[]
      xcode?: string
    }
  | {
      type: 'sim.done'
      id: string
      ok: boolean
      error?: string
      udid?: string
      path?: string
      data?: Uint8Array
    }
  | ({ type: 'sim.state'; id: string } & SimSettings)
  | { type: 'sim.frame'; udid: string; data: Uint8Array; mime: string }
  | { type: 'sim.inputs'; udid: string; ok: boolean; error?: string }
  | ({ type: 'agents.state'; agents: Agent[] } & AgentsStateExtras)
  | { type: 'chat.list'; chats: ChatSummary[] }
  | { type: 'chat.found'; id: string; hits: ChatHit[] }
  | {
      type: 'chat.commands'
      cwd: string
      agent?: string
      account?: string
      chat?: string
      commands: ChatCommand[]
    }
  /** `failed`: its log couldn't be read, and why. `items` says so too, over what came in
      since; `chat.open` reads it again. */
  | {
      type: 'chat.history'
      chat: string
      items: ChatItem[]
      info: ChatInfo
      missing?: boolean
      failed?: string
    }
  | { type: 'chat.events'; chat: string; events: ChatEvent[] }
  | ChatDraftMessage
  | ChatDraftSentMessage
  /** What came of a `chat.delete`: the chat is gone for good, or it was kept and is in the list
      again (`engine.notice` says why). `lost`: nobody refused, the server's answer didn't come,
      so the chat may be gone all the same. `why`: the reason it was kept, for one asked with
      `quiet`. */
  | { type: 'chat.deleted'; chat: string; gone: boolean; lost?: true; why?: string }
  | { type: 'mcp.list'; cwd: string; servers: McpServer[]; error?: string }
  | { type: 'mcp.done'; id: string; ok: boolean; error?: string }
  | { type: 'skills.list'; cwd: string; skills: Skill[] }
  | { type: 'skills.created'; id: string; path?: string; error?: string }
  | {
      type: 'prs.list'
      id: string
      state: 'ok' | 'no-gh' | 'signed-out' | 'failed'
      prs: PullRequest[]
      login?: string
      error?: string
    }
  /** `row`: the pull request itself, as `prs.list` has it (without its `folder`). */
  | {
      type: 'prs.detail'
      id: string
      detail?: PullRequestDetail
      row?: PullRequest
      error?: string
    }
  | ({ type: 'github.status' } & GitHubStatus)
  | {
      type: 'github.signin'
      step: 'starting' | 'code' | 'done' | 'failed'
      code?: string
      url?: string
      error?: string
    }
  | { type: 'github.done'; id: string; ok: boolean; error?: string }
  | { type: 'project.where'; path: string }
  | {
      type: 'project.made'
      id: string
      path?: string
      error?: string
      /** Made, with something to know about it (no git to set up a repository with). */
      note?: string
      /** Not made: the folder it was to go in isn't there (any more). */
      noPlace?: boolean
    }
  | ImageHostMessage
  | VoiceMessageHostMessage
  | PhoneHostMessage
  | RepoHostMessage
  | McpExtraHostMessage
  | WorkspaceHostMessage
  | PrHostMessage
  | ChecksHostMessage
  | QueueHostMessage
  | RestoreHostMessage
  | TurnCheckHostMessage
  | ScriptsHostMessage
  | EditorsHostMessage
  | ReviewHostMessage
  | ChatQuestionWaitHostMessage
  | PlacesHostMessage
  | ShellHostMessage
  | HelpersHostMessage
  | UsageHostMessage
  | FeedbackHostMessage
  | ComposerHostMessage
  | AgentsSetupHostMessage
  | AgentBrowserHostMessage
  | DevicesHostMessage
  | ComputerHostMessage
  | OwnBrowserHostMessage
  | FoldersHostMessage
  | MemoriesHostMessage
  | PromptsHostMessage
  | SchedulesHostMessage
  | ThemesHostMessage
  | ProfileHostMessage
  | ImportsHostMessage
  | { type: 'fleet.state'; state: FleetState }
  | { type: 'fleet.answer'; id: string; answer?: FleetAnswer; error?: string }
  | BackgroundHostMessage
  | TasksHostMessage
  | ParallelHostMessage

/** The coding agents Yolren connects: each is a command-line tool with its own sign-in. On
    TasteCode's server it names a source: a provider (`codex`, `claude-code`), one of a
    provider's agents (`acp:<agent>`) or an API connection (`api:<connection>`). */
export type AgentId = string

export type AgentLimit = {
  id: string
  label: string
  percent: number
  resetsAt?: number
  kind: 'session' | 'week' | 'model' | 'other'
}

export type AgentStanding = 'ready' | 'held' | 'spent' | 'unknown' | 'off'

export type AgentAccount = {
  id: string
  builtIn: boolean
  signedIn: boolean | null
  email?: string
  plan?: string
  org?: string
  metered?: boolean
  limits: AgentLimit[]
  readAt?: number
  standing: AgentStanding
  until?: number
  signingIn?: 'starting' | 'browser'
  problem?: string
  /** How many limit resets the account has to spend (the designer's); none: it has none, or
      its agent has no such thing. */
  resets?: number
  /** A reset is being spent. */
  resetting?: boolean
  /** The account's agent has a limit-reset dialog of its own and a limit window of the
      account is full with its reset still ahead: "Reset in <agent>" may open it. */
  resetInAgent?: boolean
} & AgentAccountExtras

export type Agent = {
  id: AgentId
  name: string
  installed: boolean | null
  version?: string
  active: string
  chosen: string
  accounts: AgentAccount[]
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

export type ChatSetup = {
  agent: AgentId
  model: string
  effort: ChatEffort
  mode: ChatMode
  questions?: boolean
  /** The tier the model is served on (one of its `AgentModel.tiers`); none: its own. */
  tier?: string
  /** The account of its agent a new chat starts on, or a chat moves to (an id in
      `agents.state`). None: the agent's account in use. */
  account?: string
} & ChatSetupExtras

export type ChatPart =
  /**
   * `passedOn`: another agent's words (chat/Check.tsx), or a log's, which you send on
   * (TasteCode's). `formReply`: `Label: answer` lines, your answers to a form the agent drew
   * (TasteCode's).
   */
  | { text: string; passedOn?: true; formReply?: true }
  /** `path`: where it is on disk, if it is a file there. */
  | { image: { name: string; mime: string; data: string; thumb?: string; path?: string } }
  /** `voice`: a recording made in the chat box, a WAV in base64 (TasteCode's, voice-extra.ts). */
  | { file: { name: string; path?: string; text?: string; voice?: string } }

export type ChatCommand = {
  name: string
  description: string
  hint?: string
  own?: boolean
  /** Alternative names the provider accepts for this command (e.g. review for code-review). */
  aliases?: string[]
  /** A saved prompt of yours: what picking it puts into the box. */
  text?: string
  /** The agent says it is a skill: the chat box lists it under `$` too. */
  skill?: true
}

export type ChatState = 'idle' | 'running' | 'waiting' | 'failed'

export type ChatKind = 'side' | 'inline'

/** How the turn that ended last in a chat went (`ChatSummary.ended`). */
export type ChatEnding = {
  /** The first sentence of its answer, as plain text. */
  said?: string
  /** The agent began it by itself (a wake-up, background work that ended) and changed no file:
      nothing worth calling anyone for. */
  minor?: true
  /** It was stopped, or failed. */
  cut?: true
}

export type ChatSummary = {
  id: string
  title: string
  cwd: string
  branch?: string
  agent: AgentId
  created: number
  updated: number
  state: ChatState
  unread: boolean
  /** At rest after its last turn was cut when the app closed: it reads as stopped. */
  stopped?: boolean
  /** It goes on by itself in a moment with what that cut off: nobody has to press Continue. */
  goesOnSoon?: boolean
  /** What its agent goes on with outside its turn. Absent when nothing does, and from a host
      that doesn't say. */
  background?: ChatBackground
  /** Background work of its agent that was lost (the app closed, the agent's process ended), and
      that the agent hears of with your next message: how much, and what the first of it was. */
  lost?: { count: number; names: string[] }
  /** The other chats that change files in the folder this one changes files in, right now. */
  beside?: string[]
  kind?: ChatKind
  /** How its last turn ended, for its notification. Only where the host heard that turn end, and
      until the next begins. */
  ended?: ChatEnding
  /** What it's doing, finer than `state`, for the desktop shell's signals. */
  activity?: ChatActivity
  work?: string
  /** The chat's own checkout (a private git worktree of its project, on `branch`), or the one
      of the chat it was started beside (a side chat's; no `branch` then): the
      folder its agent works in, and the one its files, changes, terminals and commits are
      in. Absent when it works in `cwd` itself (or in `work`). */
  checkout?: string
  /** What in it waits for you, oldest first: open asks, open questions, a plan waiting for a go.
      Absent when nothing does, and from a host that doesn't say. */
  waiting?: ChatWaiting[]
  /** What the agent said last, on one short line of plain text. Absent when it has said nothing
      yet, and from a host that doesn't say. */
  said?: string
} & ChatSummaryPlaces

/**
 * Work a chat's agent goes on with outside its turn (`ChatSummary.background`): helpers, and
 * commands left running. `busy`: it counts as the chat's own work, which a helper always does
 * and a command only while it is young: an old one is most likely a local server, which never
 * ends by itself.
 */
export type ChatBackground = {
  agents: number
  /** How many of `agents` are workflows. */
  workflows?: number
  commands: number
  /** When the oldest of it started. */
  since: number
  /** When the newest command started. */
  newestCommandAt?: number
  busy: boolean
}

/** One thing a chat waits for you on (`ChatSummary.waiting`). */
export type ChatWaiting = {
  /** The request's id for an ask or a question; `plan:<turn>` for a plan. */
  id: string
  kind: 'approval' | 'question' | 'plan'
  /** What is asked, on one line: the command, the file, the question; the plan's first line. */
  text: string
  /** `text` is all there is to an ask: a command of one short line, run in the chat's own folder.
      Only such an ask may be answered where nothing else of it is shown. */
  whole?: true
  /** The helper that asks, by the row of the call that started it (`ChatHelper.item`): the ask or
      question is in the helper's own conversation, and is answered there. */
  helper?: string
  /** When it began to wait. */
  since: number
}

/** A message found by its words. `result` names the hit for good, `turn` the turn it is in;
    `item` is empty where the chat isn't open (or a command holds the words). */
export type ChatHit = {
  chat: string
  item: string
  who: 'you' | 'agent'
  text: string
  result?: string
  turn?: string
}

export type McpScope = 'user' | 'project' | 'local'

export type McpServer = {
  name: string
  scope: McpScope | 'plugin' | 'claude.ai' | 'managed' | 'other'
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled'
  transport?: 'stdio' | 'http' | 'sse' | 'other'
  detail?: string
  error?: string
  tools?: number
}

export type Skill = {
  name: string
  description: string
  path: string
  where: 'user' | 'project'
  kind: 'skill' | 'command'
}

export type PullRequest = {
  url: string
  number: number
  title: string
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
  mine: boolean
  reviewing: boolean
  folder?: string
  avatar?: string
}

export type PullRequestCheck = {
  name: string
  workflow?: string
  state: 'passing' | 'failing' | 'pending' | 'skipped'
  url?: string
  took?: number
}

export type PullRequestDetail = {
  url: string
  body: string
  created: number
  commits: number
  comments: number
  changed: number
  files: {
    path: string
    added: number
    removed: number
    kind: 'added' | 'removed' | 'renamed' | 'changed'
  }[]
  labels: string[]
  mergeable: 'yes' | 'conflicts' | 'unknown'
  /** The first hundred of them, those that need a look first. */
  checks: PullRequestCheck[]
  /** How many there are. */
  checksTotal: number
  /** What all of them come to, as GitHub folds them; '' when there are none. */
  rollup: PullRequest['checks']
  reviews: {
    who: string
    avatar?: string
    state: 'approved' | 'changes' | 'commented' | 'requested' | 'dismissed'
  }[]
}

export type GitHubAccount = { login: string; active: boolean; ok: boolean }

export type GitHubStatus = {
  state: 'ok' | 'no-gh' | 'signed-out' | 'failed'
  version?: string
  accounts: GitHubAccount[]
  name?: string
  avatar?: string
  error?: string
}

export type ChatFile = { path: string; added: number; removed: number; created?: boolean }
export type ChatHunk = { oldStart: number; newStart: number; lines: string[] }
export type ChatTask = { text: string; state: 'pending' | 'running' | 'done' }
export type ChatToolKind = 'read' | 'edit' | 'run' | 'search' | 'web' | 'agent' | 'other'

export type ChatQuestion = {
  question: string
  header?: string
  multi: boolean
  options: { label: string; detail?: string }[]
} & ChatQuestionExtras

export type ChatItem =
  | {
      id: string
      kind: 'user'
      at: number
      /** An image's `path`: where it was saved on the computer the chat runs on, which
          `chat.image` reads it from. A file's: where it is there. */
      parts: (
        | { text: string }
        | { image: string; thumb?: string; path?: string }
        /** `pasted`: the text of one that was pasted in and is no file on the disk, as long as
            this window has it. */
        | { file: string; path?: string; pasted?: string }
      )[]
      /** Sent while a turn was under way: it goes to the agent when that ends. */
      queued?: boolean
    }
  | ({ id: string; kind: 'text'; text: string; live?: boolean } & ChatTextExtras)
  /** `text`: what it wrote while it thought (a summary, for most agents), when it says any;
      `cut`: there was more than is kept. */
  | {
      id: string
      kind: 'thinking'
      live?: boolean
      ms?: number
      text?: string
      cut?: boolean
    }
  | {
      id: string
      kind: 'tool'
      tool: ChatToolKind
      name: string
      title: string
      detail?: string
      /** All of what the step does, when `detail` is only its start: a long command, or what
          an ask wants to be allowed. Shown inside the row, and always while it asks. */
      full?: string
      /** What the agent said a command is for, in a few words of its own. */
      about?: string
      state: 'running' | 'asking' | 'done' | 'failed' | 'denied'
      /** When it began, while it runs. */
      at?: number
      /** How long it took, once it has ended (what it waited for your answer left out). */
      ms?: number
      /** The code a command that failed ended with. */
      exit?: number
      /** Why it failed, in one line of what it gave. */
      why?: string
      always?: string
      output?: string
      cut?: boolean
      /** `output`, `hunks` and a command's `full` are only the first and last part of it:
          `chat.whole` asks for the rest once it's looked at. */
      more?: boolean
      /** The address of a page the command serves on this computer (a dev server's). */
      page?: string
      file?: ChatFile
      hunks?: ChatHunk[]
      parent?: string
      /** The step's own id, where its row began as another's (the question whether it may run, the
          script that started it): what the server calls the step by. */
      step?: string
      /** A helper agent's call: the helper, as it stands. */
      helper?: ChatHelper
      /** An app setting the agent changed (`app_change`): the value Undo puts back. */
      undo?: { key: string; value: string | boolean }
    }
  | ({
      id: string
      kind: 'question'
      questions: ChatQuestion[]
      state: 'open' | 'answered' | 'skipped'
      answers?: Record<string, string>
    } & ChatQuestionRowExtras)
  | ({
      id: string
      kind: 'notice'
      text: string
      tone?: 'warn'
      /** A line a long turn can have many of: the conversation was compacted, or could not be
          (`failed`), the service was asked again until it answered, the chosen mode allowed a
          step. */
      of?: 'compaction' | 'failed' | 'retry' | 'allowed'
    } & ChatNoticeExtras)
  | { id: string; kind: 'wrap'; recap: string; ask?: string; replies?: string[]; closed?: boolean }
  | {
      id: string
      kind: 'turn'
      state: 'done' | 'stopped' | 'failed'
      ms: number
      /** When it ended, where that is known. */
      ended?: number
      tokens?: number
      files: ChatFile[]
      /** Its changes were undone since: `files` is what it had changed. */
      undone?: boolean
      error?: string
      point?: string
      /** Cut off by the app closing mid-turn (ended as it started again): the newest such
          turn offers to go on. */
      cut?: boolean
      /** Stopped by the account reaching a usage limit: the newest such turn says so, and when
          it's back. */
      limit?: boolean
      /** What other agents, asked to check its changes, found: oldest first. */
      checks?: ChatCheck[]
      /** It ran in another app, whose saved chat this is read from: its steps are folded
          however it ended, for nobody here saw them happen. */
      elsewhere?: boolean
    }

export type ChatInfo = {
  setup: ChatSetup
  account?: string
  session?: string
  model?: string
  doing?: string
  /** When what runs now is past its own time limit (0: nothing runs, or something without one). */
  overdue?: number
  since?: number
  tasks: ChatTask[]
  files: ChatFile[]
  turns: number
  worked: number
  tokens: { in: number; out: number; cached: number }
  cost: number
  context?: { used: number; max: number }
  pr?: { url: string; number: number }
  /** What this chat's agent can't do here, so the controls for it stay away. */
  can?: ChatCan
  /** The chat has earlier turns that aren't here yet (a long chat comes newest turns
      first): `chat.older` asks for more of them. */
  older?: boolean
  /** The command it works towards (`/until`); null or missing: none. */
  until?: ChatUntil | null
} & ChatInfoExtras

export type ChatEvent =
  { item: ChatItem } | { add: string; text: string } | { info: Partial<ChatInfo> }

export type SimAction =
  | { kind: 'screenshot' }
  | { kind: 'record'; on: boolean }
  | { kind: 'appearance'; value: 'light' | 'dark' }
  | { kind: 'contrast'; on: boolean }
  | { kind: 'textSize'; value: string }
  | { kind: 'statusBar'; clean: boolean }
  | { kind: 'location'; at: { lat: number; lon: number } | null }
  | { kind: 'openUrl'; url: string }
  | { kind: 'addMedia'; paths: string[] }
  | { kind: 'erase' }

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

export type SimSettings = {
  appearance: 'light' | 'dark' | null
  contrast: boolean | null
  textSize: string | null
  cleanStatusBar: boolean
  recording: boolean
}

export type FileEntry = { name: string; dir: boolean; ignored: boolean }

export type ChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'

export type Change = {
  file: string
  from?: string
  status: ChangeStatus
  added: number
  removed: number
  binary?: boolean
}

export type SimDevice = { udid: string; name: string; runtime: string; state: string }

export type WindowMaterial = 'glass' | 'vibrancy' | 'acrylic' | 'none'

/**
 * A window that what is behind it shines through softly (Settings › Appearance › Glass). `on`: the
 * person wants it. `can`: this system draws it (`yes`), its own transparency is switched off
 * (`off`), or it has none to draw (`no`). It is there while `on` and `yes`.
 */
export type WindowGlass = { on: boolean; can: 'yes' | 'off' | 'no' }

/**
 * What the system does with this app's notifications now: it shows them (`on`), or why not.
 * `quiet`: Do not disturb is on, they go to its list without a word. `urgent-only`: it is on, and
 * lets the urgent ones through (`SystemNote.urgent`). `list-only`: they always go there, showing
 * them is off for this app. `app-off`, `all-off`: switched off for this app, or for every app.
 * `unasked`: the person has not answered yet whether it may (macOS). `unknown`: the system doesn't
 * say.
 */
export type NotificationState =
  'on' | 'quiet' | 'urgent-only' | 'list-only' | 'app-off' | 'all-off' | 'unasked' | 'unknown'

/** `silent`: without the sound the system plays with a notification. `urgent`: the person is
    needed, or waits for it; Windows shows it also while Do not disturb is on, once they allowed
    that. Elsewhere it is like any other. */
export type SystemNote = {
  title: string
  body: string
  tag: string
  silent?: boolean
  urgent?: boolean
}

/** What came of a notification. `waits`: an agent uses the computer, it comes up after that. */
export type SentNote = { sent: boolean; state: NotificationState; waits?: true }

/** What something dropped on the window is. `folder`: its whole path (what a shortcut or a link
    leads to counts as dropped itself). Else why there is none: it is a file, it isn't there (any
    more), or it can't be read. */
export type DroppedThing = {
  name: string
  folder?: string
  why?: 'file' | 'missing' | 'unreadable'
}

export type DesktopBridge = {
  platform: string
  material: WindowMaterial
  connect(): void
  openFolder(): Promise<string | null>
  /** The same dialog with several folders to choose in one go; none: it was cancelled. Missing in
      a desktop app from before it. */
  openFolders?(): Promise<string[]>
  /** What the dropped things are, in the order they came. Missing in a desktop app from before it. */
  dropped?(files: File[]): Promise<DroppedThing[]>
  onFullScreen(listener: (full: boolean) => void): void
  trash(path: string): Promise<boolean>
  reveal(path: string): void
  pathForFile(file: File): string
  /** A picture the page cannot open by itself (an iPhone's HEIC), as the system reads it: a data
      URL of a JPEG, at most a large screen's size. Null where the system cannot read it either. */
  pictureOf?(file: File): Promise<string | null>
  popOut(): void
  setPinned(pinned: boolean): void
  notify(note: SystemNote): void
  onNotificationClick(listener: (tag: string) => void): void
  /** A notification that isn't silent came up on a desktop that plays no sound of its own with
      one (Linux): the page plays it. */
  onNotificationSound?(listener: () => void): void
  /** What the system does with the notifications, and which of them are done with. Missing in a
      desktop app from before it. */
  notifications?: {
    /** The chats of these tags were seen: their notifications go, from the system's list too. */
    seen(tags: string[]): void
    /** `fresh`: asked anew, not what was heard a moment ago. */
    state(fresh?: boolean): Promise<NotificationState>
    /** Shows one and says what came of it: one to try, or an agent’s ping. */
    test(note: SystemNote): Promise<SentNote>
    /** Opens the system's own page about them. */
    openSettings(): void
    /** Whether the window is in front of you: it has the focus (a web page inside it, too) and the
        screen is not locked. Called with what holds now, then with each change. */
    onFront(listener: (front: boolean) => void): void
  }
  /** Shows the menu of a right click in a terminal: Copy (of what is selected) and Paste. */
  terminalMenu(selected: boolean): void
  theme(source: 'system' | 'light' | 'dark'): Promise<boolean>
  /** The ground each look's theme gives the window, kept for the next start; a look that is not
      named has the app's own. Missing in a desktop app from before themes. */
  grounds?(colours: { dark?: string; light?: string }): void
  /** The main window as glass. Missing in a desktop app from before it. */
  glass?: {
    state(): Promise<WindowGlass>
    /** Answers once the window is changed; kept for the next start. */
    set(on: boolean): Promise<WindowGlass>
    /** The person switched the system's own transparency on or off. */
    onChange(listener: (glass: WindowGlass) => void): void
  }
  frame: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    onMaximized(listener: (maximized: boolean) => void): () => void
  }
  zoom: {
    get(): number
    set(factor: number): void
  }
}
