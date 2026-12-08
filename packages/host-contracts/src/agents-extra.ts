/**
 * What TasteCode's server knows about an agent beyond the desktop host's two: its models,
 * the permission modes it can run in, what it can do, and how it's installed and signed in.
 * Every field is optional, so the desktop host's own agents (which say none of it) still fit.
 */
import type { ChatMode } from './index'

/** One of an agent's models, as the agent names it. */
export type AgentModel = {
  id: string
  name: string
  description?: string
  /** The one a new chat starts on when you picked none. */
  default?: boolean
  /** How hard it can think, from the least to the most. Empty: nothing to choose. */
  efforts: string[]
  /** The effort it starts on. */
  effort?: string
  /** It can look at images. */
  images?: boolean
  family?: string
  /** When it came out (an ISO date). */
  released?: string
  deprecated?: boolean
}

/** What an agent can do. Only `false` takes a control away. */
export type AgentCan = {
  /** More than one account. */
  accounts?: boolean
  images?: boolean
  /** Its questions to you can be turned off. */
  questions?: boolean
  /** A turn under way can be stopped. */
  stop?: boolean
}

export type AgentExtras = {
  /** Which logo it wears (a key of the interface's logos; one it doesn't know gets a plain mark). */
  logo?: string
  models?: AgentModel[]
  /** Whether its models have been read. */
  modelsState?: 'loading' | 'ready' | 'failed'
  /** The permission modes it can run in. None: all of them. */
  modes?: ChatMode[]
  can?: AgentCan
  /** How to get it: a command to run, or a page that says how. */
  install?: { command?: string; url?: string }
  /** How it signs in: on its page in the browser, or in its own command-line tool. */
  login?: 'browser' | 'cli'
  /** What's wrong with it, when something is. */
  problem?: string
}
