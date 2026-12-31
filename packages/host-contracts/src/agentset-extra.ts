/**
 * Setting the agents up, beyond signing in (`agents-extra.ts` has the agents themselves):
 * which agents are listed, installing and updating an agent's command-line tool, whether an
 * agent may start helpers on other agents, which models the picker leaves out, API
 * connections and their keys, an account's name, and sign-ins already on this computer.
 * TasteCode's server through the window's engine answers them; the two-agent desktop host
 * doesn't, and the window shows none of it there.
 */
import type { AgentId } from './index'

/** An agent that can be listed, or is: every agent the backend can run on its own, and each
    agent it reaches through another (an ACP agent). */
export type AgentChoice = {
  id: AgentId
  name: string
  /** A key of the window's logo map, as `Agent.logo`. */
  logo?: string
  /** Shown in the window's lists now. */
  added: boolean
  /** null: still looking for it. */
  installed: boolean | null
  /** The agent it's reached through, for one that runs through another (its name). */
  through?: string
  /** Its tool can be installed from here (`agents.install`); else only by its page. */
  canInstall?: boolean
  /** The line `agents.install` runs, as its maker gives it: read before it is pressed. */
  install?: string
  /** A program that line runs through and that isn't here ("Node.js"): it has to come first. */
  needs?: string
  /** That page: how its maker says to install it. */
  guide?: string
  /** Who makes it, as the maker names itself; absent: the backend can't say. */
  maker?: string
  /** What it is and what it is for, in half a line; absent: the backend can't say. */
  about?: string
  /** It is listed because you put it there; absent for one that is listed from the start. */
  asked?: true
}

/** An agent of your own: any tool that speaks the Agent Client Protocol, by its command. */
export type OwnAgent = {
  /** As the window's lists name it. */
  id: AgentId
  name: string
  /** The program and its arguments, as one line to read. */
  command: string
}

/** An install or update of an agent's command-line tool, running on the backend or ended. */
export type AgentRun = {
  agent: AgentId
  kind: 'install' | 'update'
  /** `waiting`: asked for, and not begun yet (`chats`). */
  phase: 'waiting' | 'running' | 'done' | 'failed' | 'stopped'
  /** The last line it printed. */
  line?: string
  /** The version an update brings. */
  version?: string
  /** How many chats of this agent work now: an update that would take their files away begins once
      they are done. None: it waits for another update to end. */
  chats?: number
}

/** A newer release of an agent's tool than the one on this computer. */
export type AgentUpdate = {
  agent: AgentId
  current?: string
  latest?: string
  /** It can be updated from here; else only from its page (`url`). */
  canUpdate: boolean
  url: string
  /** Where its makers say what is new. */
  notes?: string
}

/** The services an API connection can reach, as the backend names them. */
export type ApiService = 'openai' | 'anthropic' | 'openrouter' | 'kimi' | 'zai' | 'custom'
/** How the backend speaks to the service. */
export type ApiProtocol = 'openai-responses' | 'anthropic-messages' | 'openai-compatible'

/** An API connection: a service reached with a key of yours, billed by use. */
export type ApiConnection = {
  id: string
  name: string
  service: ApiService
  protocol: ApiProtocol
  /** https, or http on 127.0.0.1. */
  url: string
  /** The model new chats on it start on; none: the service's first. */
  model?: string
  on: boolean
  /** A key is saved for it (the key itself never comes back). */
  keySaved: boolean
  /** Why it can't be used now, in words to show as they are. */
  problem?: string
}

/** An account folder an agent's tool has used on this computer that isn't an account here. */
export type FoundAccount = {
  agent: AgentId
  /** The folder. */
  home: string
  /** A name for it, free among the agent's accounts. */
  name: string
  /** When the tool last wrote there (ms). */
  usedAt?: number
}

export type AgentsSetup = {
  /** False until the backend has said which agents there are. */
  known: boolean
  roster: AgentChoice[]
  runs: AgentRun[]
  updates: AgentUpdate[]
  /** Whether an agent may start sub-agents on other agents without being asked to; absent:
      the backend can't say. */
  helpers?: boolean
  /** Whether a helper may run as another of its agent's accounts than its chat's (the backend
      picks one with room); absent: the backend can't say. */
  helperAccounts?: boolean
  /** Whether helpers that worked when the app closed go on at its next start; absent: the
      backend can't say. */
  helpersGoOn?: boolean
  /** Whether agents first answer in a sentence or two what they understood and will do, then
      work; absent: the backend can't say. */
  replyFirst?: boolean
  /** null: the backend keeps no API connections, so none can be made. */
  connections: ApiConnection[] | null
  found: FoundAccount[]
  /** The agents you added by their command; absent: the backend can't run any. */
  own?: OwnAgent[]
}

/** A way a model can be served, as the model declares it (a faster, pricier tier, say). */
export type AgentTier = { id: string; name: string; description?: string }

/** What a model carries beyond the agents service's fields (`AgentModel`). */
export type AgentModelSetup = {
  /** You left it out of the model picker (Settings). */
  hidden?: boolean
  /** The tiers it can be served on; absent: one way only. */
  tiers?: AgentTier[]
  /** The tier it's served on when none is asked for. */
  tier?: string
}

export type AgentsSetupClientMessage =
  /** Start hearing about the setup: answered with `agents.setup` at once and on every
      change, until the window goes. Reads what's slow to read (releases, account folders)
      only now. */
  | { type: 'agents.setup.watch' }
  /** Shows an agent in the lists, or stops showing it. */
  | { type: 'agents.list'; agent: AgentId; on: boolean }
  /** Installs an agent's tool on the backend, or updates it. */
  | { type: 'agents.install'; agent: AgentId }
  | { type: 'agents.update'; agent: AgentId }
  /** Stops an install or update under way; `forget`: puts an ended one's line away. */
  | { type: 'agents.stopRun'; agent: AgentId; forget?: boolean }
  /** Asks the agents' release pages again now. */
  | { type: 'agents.checkUpdates' }
  /** Whether agents may start sub-agents on other agents without being asked to. */
  | { type: 'agents.helpers'; on: boolean }
  /** Whether a helper may run as another of its agent's accounts than its chat's. */
  | { type: 'agents.helperAccounts'; on: boolean }
  /** Whether helpers that worked when the app closed go on at its next start. */
  | { type: 'agents.helpersGoOn'; on: boolean }
  /** Whether agents reply in a sentence or two before they work (sessions started after it). */
  | { type: 'agents.replyFirst'; on: boolean }
  /** Leaves models out of the model picker, or puts them back (`ChatSetup` keys:
      `<agent>:<URI-encoded model id>`). */
  | { type: 'agents.hide'; keys: string[]; hidden: boolean }
  /** Makes or changes an API connection, with its key when one is given. Answered by
      `agents.done` with `id`. */
  | {
      type: 'agents.connection'
      id: string
      connection: Omit<ApiConnection, 'keySaved' | 'problem'>
      key?: string
    }
  | { type: 'agents.dropConnection'; id: string; connection: string }
  /** Adds an agent of your own by its command, once it has answered as an agent does. Answered by
      `agents.done` with `id`. */
  | { type: 'agents.addOwn'; id: string; name: string; command: string }
  /** Gives the adding with that `id` up: an agent that answers after all is not kept. */
  | { type: 'agents.leaveOwn'; id: string }
  | { type: 'agents.dropOwn'; id: string; agent: AgentId }
  /** Names an account (answered by `agents.done`). */
  | { type: 'agents.rename'; id: string; agent: AgentId; account: string; name: string }
  /** Makes a found folder an account of its agent (answered by `agents.done`). */
  | { type: 'agents.adopt'; id: string; agent: AgentId; home: string; name: string }

export type AgentsSetupHostMessage =
  | { type: 'agents.setup'; setup: AgentsSetup }
  /** How one of the asks above went: `error` in words to show. */
  | { type: 'agents.done'; id: string; ok: boolean; error?: string }
