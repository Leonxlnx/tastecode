/**
 * What an agent carries beyond the two-agent host's fields, for a backend that runs many
 * agents (TasteCode's server through the window's engine). Every field is optional: absent,
 * the window behaves as it did with the host that knew only Claude Code and Codex.
 */
import type { AgentModelSetup } from './agentset-extra'
import type { ChatMode } from './index'

/** One of an agent's models, as the agent itself reports it. */
export type AgentModel = {
  /** The agent's own id for the model; `ChatSetup.model` carries it verbatim. `''` is the
      agent's default model, when it can't list its models. */
  id: string
  name: string
  description?: string
  /** The one the agent starts on when nothing is picked. */
  default?: boolean
  /** How hard it can think, low to high, as the agent names the levels. Empty: no effort
      control. */
  efforts: string[]
  /** The level it starts on. */
  effort?: string
  /** Whether it sees attached images. Absent: the agent's `can.images` decides. */
  images?: boolean
  /** Whether it hears a voice message as the recording itself. Absent: it doesn't. */
  audio?: boolean
  family?: string
  /** Release date, YYYY-MM-DD. */
  released?: string
  /** The maker's API list price, USD per million tokens. A plan isn't billed by it. */
  price?: { input: number; output: number }
  /** Its context window in tokens, where its agent gives every model the same one. */
  context?: number
  /** Still listed but superseded or retiring. */
  deprecated?: boolean
} & AgentModelSetup

/** What an agent can do. Absent, or an absent flag: as the two-agent host did (available). */
export type AgentCan = {
  /** Further accounts can be added, chosen and removed. */
  accounts?: boolean
  /** Attached images reach the model. */
  images?: boolean
  /** Its questions can be turned off for a chat (`ChatSetup.questions`). */
  questions?: boolean
  /** A running turn can be stopped. */
  stop?: boolean
  /** Its plan limits can be read (false: it reports none, so none are shown or waited for). */
  limits?: boolean
  /** It can plan first (`ChatSetup.plan`). Unlike the flags above, only `true` offers it: the
      two-agent host never ran a plan turn. */
  plan?: boolean
  /** Shows a question before it acts, in the modes that promise one. False: it has no way to
      ask, so it runs commands without a question in every mode. */
  ask?: boolean
}

export type AgentExtras = {
  /** A key of the window's logo map; a key it doesn't know gets the generic mark. */
  logo?: string
  models?: AgentModel[]
  /** `loading` while the models are read, `failed` when the agent couldn't list them. */
  modelsState?: 'loading' | 'ready' | 'failed'
  /** The permission modes it can run, most careful first. Absent: every mode. */
  modes?: ChatMode[]
  can?: AgentCan
  /** How to get it when it's not installed. */
  install?: { command?: string; url?: string }
  /** How it signs in: on a page in the browser, or through its own command-line tool.
      Absent: it can't be signed in from here (an API connection keeps its key elsewhere). */
  login?: 'browser' | 'cli'
  /** A 'cli' sign-in that is known to end on a page in the browser. Absent: its tool may ask for
      everything in its own terminal, which is shown in the app. */
  loginOpensPage?: boolean
  /** Why it can't be used now, in words to show as they are. */
  problem?: string
  /** Why the last account to be added could not be, until the next try. */
  addProblem?: string
}

/** What an account carries beyond the two-agent host's fields. */
export type AgentAccountExtras = {
  /** The name the user gave the account ("Work"), shown in place of its address or plan.
      Absent: it has none (the server's own "Default" and "Account <n>" don't count), and the
      account goes by its address or plan as before. */
  label?: string
  /** A sign-in that runs in the agent's own command-line tool, while it runs: what that tool
      shows, so the person can read and answer it (`agents.signInInput`). Absent: none runs, or
      the agent signs in on a page. */
  signInTerminal?: SignInTerminal
  /** The account's agent open at its limit-reset dialog (`agents.openReset`), while it runs:
      its keys and size go through `agents.signInInput` / `agents.signInResize`. */
  resetTerminal?: SignInTerminal
}

/** What an agent's command-line tool shows while it signs in. */
export type SignInTerminal = {
  /** Its latest output as it printed it, control sequences kept: the end of everything it
      printed, cut to a bounded length. */
  output: string
  /** Where `output` starts in everything it printed, so a window that showed part of it
      writes only what is new. */
  offset: number
  /** The code it asks the person to confirm on its page, when it shows one. */
  code?: string
  /** The page it opened for the sign-in. */
  url?: string
}

/** What `agents.state` carries beyond the agents. */
export type AgentsStateExtras = {
  /** The first full roster is in: every agent looked for, every installed agent's sign-in
      asked (answered, or it couldn't say) and the models of each that may run read, or the
      reads ran out of time. Until then the chat box neither sends nor picks a model. Absent:
      the host answers whole (the two-agent host, the demo), so it is complete. */
  complete?: boolean
  /** The providers this build offers, by provider id (the first part of an agent's id:
      `opencode`, `acp` for `acp:kimi`), whether or not the user lists them. A chat whose
      agent's provider isn't here stays readable but can't run in this build. Absent: the host
      can't say, so every provider counts as offered. */
  offered?: string[]
}
