/**
 * MCP servers and skills for every agent, as TasteCode's server keeps them: Settings ›
 * Connections and Skills show them under the host's own Claude Code lists. The host answers
 * `mcp.*` and `skills.*` from Claude Code's own configuration; these are the engine's, named
 * apart (`agentMcp.*`, `agentSkills.*`) so neither family is ever routed to the other's
 * answerer.
 *
 * An agent here is one of the server's agents (Codex, Claude Code, …). Each keeps its own
 * servers and skills per project: the ones TasteCode adds for it, and the ones it loads from
 * its own settings.
 */

/** An agent that can have MCP servers and skills. `id` as in `Agent.id`. */
export type ToolAgent = { id: string; name: string }

/** One tool an MCP server offers. */
export type AgentMcpTool = { name: string; description?: string }

/** What can be done with one server here. Absent: it can't. */
export type AgentMcpServerCan = {
  /** Start its sign-in on its page in the browser (again, when it has one). */
  signIn?: boolean
  signOut?: boolean
  /** Restart its connection in the project's running chats. */
  reconnect?: boolean
  /** Take it away: TasteCode's from this project, the agent's own from its settings (for
      every project, and for the agent outside TasteCode too). */
  remove?: boolean
  /** Stop loading one of the agent's own in this project, or load it here again. */
  turnOff?: boolean
  turnOn?: boolean
}

export type AgentMcpServer = {
  id: string
  /** Its display name, else its id. */
  name: string
  /** Added in TasteCode for this agent in this project, or from the agent's own settings. */
  from: 'tastecode' | 'agent'
  /** Where the agent loads one of its own from: your settings, for every project (`user`); a
      file in the project that everyone who opens it shares, such as `.mcp.json` (`project`);
      your settings for this project only (`local`); a plugin; a connector of your account;
      your organization's settings (`managed`). Absent: the agent doesn't say. */
  origin?: 'user' | 'project' | 'local' | 'plugin' | 'connector' | 'managed'
  /** Loaded in this project's chats. */
  on: boolean
  /** How its connection stands; `unknown`: the agent doesn't say. */
  state: 'ready' | 'starting' | 'stopped' | 'failed' | 'unknown'
  /** Why it failed. */
  error?: string
  /** Reached through a command it runs on this computer, or at an address. */
  kind?: 'stdio' | 'http'
  /** What it runs or calls, cut to the command's name or the address's host (the rest can
      hold tokens). */
  detail?: string
  description?: string
  /** `needed`: it waits for a sign-in; `done`: it has one. Absent: none, or not said. */
  auth?: 'needed' | 'done'
  /** It waits for a sign-in that only the agent itself can start. */
  signInElsewhere?: boolean
  tools: AgentMcpTool[]
  resources: number
  templates: number
  can: AgentMcpServerCan
}

/** One agent's servers for one folder, as the engine knows them now. */
export type AgentMcpState = {
  /** The agents there are (the server's installed agents). */
  agents: ToolAgent[]
  /** False until the server has said which agents there are. */
  agentsKnown: boolean
  /** The agent and folder this is for ('' : none yet). */
  agent: string
  cwd: string
  /** The agent's account whose servers these are (an id in `agents.state`); absent: its
      default one. */
  account?: string
  /** The list has been read for this agent and folder. */
  known: boolean
  /** It's being read (again). */
  loading: boolean
  /** The agent is still collecting its servers: the list may grow. */
  checking: boolean
  /** The servers from its own settings can be listed; false: chats load them, but they
      can't be shown here. */
  listed: boolean
  can: {
    add: boolean
    /** Turn one of its own settings' servers off here by its name (when they aren't listed). */
    turnOffByName: boolean
    /** Stop a sign-in under way (else it runs until its page is done with). */
    cancelSignIn: boolean
  }
  servers: AgentMcpServer[]
  /** Why the list couldn't be read. */
  error?: string
  /** A sign-in started here: waiting for the browser, or how it ended. */
  signIn?: { server: string; state: 'waiting' | 'done' | 'failed'; error?: string }
}

/** What can be done to one server (`agentMcp.do`). */
export type AgentMcpAction =
  'signIn' | 'cancelSignIn' | 'signOut' | 'reconnect' | 'remove' | 'turnOff' | 'turnOn'

/** A skill (a folder with a SKILL.md), the agent's or one that comes with TasteCode. */
export type AgentSkill = {
  id: string
  name: string
  description: string
  /** Its folder; absent: the agent keeps it where it can't be shown. */
  path?: string
  /** The project's, yours, the agent's own, or your organization's. */
  scope: 'project' | 'user' | 'system' | 'admin'
  on: boolean
  /** What it needs and doesn't have. */
  missing: { dependency: string; message: string }[]
}

/** One agent's skills for one folder, as the engine knows them now. */
export type AgentSkillsState = {
  agents: ToolAgent[]
  agentsKnown: boolean
  agent: string
  cwd: string
  /** The agent's account whose skills these are; absent: its default one. */
  account?: string
  known: boolean
  loading: boolean
  /** Its own skills can be listed. */
  listed: boolean
  can: { toggle: boolean; install: boolean }
  /** A folder to install from is picked in the system's own picker (the desktop app); else
      its path is typed. */
  picker: boolean
  /** The project's skills for this agent. */
  skills: AgentSkill[]
  /** The skills that come with TasteCode: every agent's chats can use them. */
  included: AgentSkill[]
  /** Skills that couldn't be read, and why. */
  problems: { path: string; message: string }[]
  /** Why the list couldn't be read. */
  error?: string
}

/** Window → engine. An agent's own servers and skills are one of its accounts': `account`
    names it (an id in `agents.state`); absent, the account its new chats start on. */
export type McpExtraClientMessage =
  /** Hear about one agent's servers for a folder (no `agent`, or one that isn't there: the
      first agent): answered with `agentMcp.state` at once and on every change, until another
      watch or an unwatch. */
  | { type: 'agentMcp.watch'; agent?: string; cwd: string; account?: string }
  | { type: 'agentMcp.unwatch' }
  /** Read the watched list again. */
  | { type: 'agentMcp.refresh' }
  /** Adds a server for an agent in a folder: a command line it runs (`stdio`) or an address
      it calls (`http`). Answered by `agentMcp.done`. */
  | {
      type: 'agentMcp.add'
      id: string
      agent: string
      cwd: string
      name: string
      kind: 'stdio' | 'http'
      target: string
    }
  /** Does something to one server (`turnOff` also takes a name the list doesn't have).
      Answered by `agentMcp.done`; a sign-in's with the page to open. */
  | {
      type: 'agentMcp.do'
      id: string
      agent: string
      cwd: string
      server: string
      action: AgentMcpAction
      account?: string
    }
  | { type: 'agentSkills.watch'; agent?: string; cwd: string; account?: string }
  | { type: 'agentSkills.unwatch' }
  | { type: 'agentSkills.refresh' }
  /** Turns a skill on or off for an agent in a folder. Answered by `agentSkills.done`. */
  | {
      type: 'agentSkills.setEnabled'
      id: string
      agent: string
      cwd: string
      skill: string
      on: boolean
      account?: string
    }
  /** Copies a skill's folder into the project for an agent; no `folder`: the system's folder
      picker asks for it. Answered by `agentSkills.done` (`name`: the skill installed; none:
      the picker was closed). */
  | {
      type: 'agentSkills.install'
      id: string
      agent: string
      cwd: string
      folder?: string
      account?: string
    }

/** Engine → window. */
export type McpExtraHostMessage =
  | { type: 'agentMcp.state'; mcp: AgentMcpState }
  /** An add or a server's action done, or why not. `applies`: when chats get the change,
      running ones once they finish what they're on, or new and resumed ones. `url`: a
      sign-in's page, to open in the browser. */
  | {
      type: 'agentMcp.done'
      id: string
      ok: boolean
      error?: string
      applies?: 'running' | 'new'
      url?: string
    }
  | { type: 'agentSkills.state'; skills: AgentSkillsState }
  | { type: 'agentSkills.done'; id: string; ok: boolean; error?: string; name?: string }
