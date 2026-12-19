/**
 * Several runs of one prompt (TasteCode's server's `runGroups.*`): each run a chat of its own
 * in a private checkout on its own branch. On unless the server has the feature off; the
 * window shows no entry point while `parallel.state` says it is off.
 */
import type { ChatSetup } from './index'
import type { ChatWhere } from './workspace-extra'

/** Where one run stands, read from its chat whenever the group is read. */
export type ParallelRunState = 'starting' | 'working' | 'needs_you' | 'done' | 'failed' | 'stopped'

export type ParallelRun = {
  /** From 1, in the order the runs were asked for. */
  number: number
  /** The run's chat; absent when it never started. */
  chat?: string
  /** The agent's provider, model and account the run was asked to use. */
  provider: string
  model?: string
  account?: string
  state: ParallelRunState
  /** Why it could not start, or why its turn failed. */
  error?: string
  branch?: string
  /** Its private checkout's folder, while it exists. */
  checkout?: string
  checkoutRemoved: boolean
  /** Read from git against the commit its checkout started from. */
  result?: { commits: number; files: string[]; fileCount: number; uncommitted: boolean }
}

export type ParallelGroup = {
  id: string
  cwd: string
  /** The branch every run started from; absent: where the folder was. */
  base?: string
  prompt: string
  created: number
  /** The chat the prompt was typed in. */
  source?: string
  /** The run the person kept, once they kept one. */
  kept?: string
  runs: ParallelRun[]
}

/** Window → engine. */
export type ParallelClientMessage =
  | { type: 'parallel.status'; id: string }
  /** Start `count` runs of `prompt` in `cwd`, each with the chat box's setup and from `where`. */
  | {
      type: 'parallel.start'
      id: string
      cwd: string
      prompt: string
      count: number
      setup: ChatSetup
      /** Several models of the chat box's agent, one run each, instead of `count` alike. */
      models?: string[]
      where?: ChatWhere
      /** The chat the prompt was typed in; a kept run's changes go to its folder. */
      source?: string
    }
  | { type: 'parallel.list'; id: string; cwd?: string }
  /** Remove one run's checkout; `force` is the person saying to throw uncommitted work away. */
  | { type: 'parallel.remove'; id: string; group: string; chat: string; force?: boolean }
  /** Stop every run of the group that still works. */
  | { type: 'parallel.stop'; id: string; group: string }
  /** Keep one run: its changes go to the source chat's folder, every checkout is removed. */
  | { type: 'parallel.keep'; id: string; group: string; chat: string }

/** Engine → window. */
export type ParallelHostMessage =
  | { type: 'parallel.state'; id: string; enabled: boolean }
  | { type: 'parallel.started'; id: string; group?: ParallelGroup; error?: string }
  | { type: 'parallel.groups'; id: string; groups: ParallelGroup[]; error?: string }
  | { type: 'parallel.removed'; id: string; group?: ParallelGroup; error?: string }
  | { type: 'parallel.stopped'; id: string; group?: ParallelGroup; error?: string }
  | { type: 'parallel.kept'; id: string; group?: ParallelGroup; error?: string }
