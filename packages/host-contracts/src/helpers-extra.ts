/**
 * A chat's helpers: the agents a chat's agent starts for part of the work (sub-agents), each
 * on the call that started it. TasteCode's server says what each is doing; the window lists
 * them (the right panel's Subagents) and opens one to read its conversation.
 *
 * A helper's conversation travels as an ordinary chat under an id the window names (`as`):
 * `chat.history` and then `chat.events` for it, `chat.answer` for what it asks, `chat.stop` to
 * stop it. Only `chat.helpers` and `chat.helper` are new.
 */

/** One agent of a workflow. What is absent, nobody said. */
export type ChatWorkflowAgent = {
  id: string
  /** What the workflow calls it. */
  label?: string
  /** Its place in `ChatWorkflow.phases`. */
  phase?: number
  state: 'queued' | 'running' | 'done' | 'failed' | 'stopped'
  /** The sort of agent it is ("Explore"). */
  type?: string
  model?: string
  /** That model by its own name, when it is known. */
  modelName?: string
  effort?: string
  at?: number
  ms?: number
  tools?: number
  tokens?: number
  /** What it does now. */
  now?: string
  /** What it was asked, or the start of it. */
  task?: string
  /** What it found, or why it failed; or the start of that. */
  report?: string
  /** Its conversation can be read (`chat.helper` with `agent`), by this name. */
  transcript?: string
}

/** A script that starts agents of its own, in phases: one row for all of them. */
export type ChatWorkflow = {
  name?: string
  phases?: string[]
  agents?: ChatWorkflowAgent[]
  /** How many it started so far, how many are over, and how many of those failed. */
  total: number
  ended: number
  failed: number
}

/** A subagent as its row in the chat and the Tasks tool show it. */
export type ChatHelper = {
  /** The chat's row that started it (the agent's call): the helper's id in the chat. */
  item: string
  /** What the agent calls it ("Explore"). */
  name?: string
  /** The sort of agent it was started as ("Explore", "code-reviewer"). */
  type?: string
  /** What it was asked to do, in the agent's words. */
  task?: string
  /** It is a workflow: one row for all the agents its script starts. */
  workflow?: ChatWorkflow
  state: 'running' | 'done' | 'failed' | 'stopped'
  /** The agent went on without waiting for it. */
  background?: boolean
  /** The tools it has used so far. */
  tools?: number
  /** The tokens it has used so far. */
  tokens?: number
  /** When it started. */
  at: number
  /** How long it worked, once it's over. */
  ms?: number
  /** When it ended, where that is known: later than `at` plus `ms` once it was sent on after a
      rest. */
  ended?: number
  /** The tool it's using now, while it runs. */
  now?: string
  /** What it reported: how it's going, or what it found. */
  report?: string
  /** It waits for you: to allow a step, or for an answer. */
  needs?: 'approval' | 'input'
  /** What it needs is asked by a helper of its own, in that one's conversation: which one.
      `chat.helper` with `asks` opens it. */
  asking?: string
  /** It hasn't started its next stretch yet: others work, or its agent asked for a pause. */
  queued?: true
  /** The branch its work is on, when it worked in a checkout of its own. */
  branch?: string
  /** Source id for an app launch. Native subagents belong to their chat's provider. */
  source?: string
  /** Source id of the agent it runs on, for its logo: `source`, else its chat's own. Left out
      while the roster doesn't list that agent (removed since, or not read yet). */
  agent?: string
  /** The subagent's own model id, when reported. */
  model?: string
  /** How hard that model thinks for it, when reported. */
  effort?: string
  /** The provider, model and, when needed, account as displayed in Subagents. */
  on?: string
  /** The id of the account it runs as (`AgentAccount.id`), where that says something: another one
      than its chat's, or one of several of another agent. The window calls it as everywhere. */
  account?: string
  /** That model by its own name, when it is known, for a row with no room for all of `on`. */
  modelName?: string
  /** It can be stopped by itself (`chat.helperStop`), while the chat's agent goes on. */
  stops?: true
  /** Stop was pressed and it still runs. */
  stopping?: true
  /** Why the last Stop did nothing. */
  problem?: string
  /**
   * Its conversation can be read (`chat.helper`). `live`: a chat of its own, followed as it
   * goes, whose asks can be answered and which can be stopped. `saved`: the agent's own saved
   * copy, read again every few seconds while it runs. Absent: there's only what's here.
   */
  transcript?: 'live' | 'saved'
}

/** Window → host. */
export type HelpersClientMessage =
  /** Start (or stop) hearing about a chat's helpers: answered with `chat.helpers` at once and
      on every change, newest first. */
  | { type: 'chat.helpers'; chat: string; watch: boolean }
  /** Open (or close) one helper's conversation as a chat under `as`: answered with
      `chat.history` for `as` (with `missing` when there's no conversation to read), then
      `chat.events` as it goes on. `asks`: the conversation that asks in its place
      (`ChatHelper.asking`), not its own. `agent`: that of one agent of a workflow
      (`ChatWorkflowAgent.transcript`). */
  | {
      type: 'chat.helper'
      chat: string
      item: string
      as: string
      open: boolean
      asks?: true
      agent?: string
    }
  /** Stop these helpers and nothing else: the chat's agent goes on. Each says how it went
      (`ChatHelper.stopping`, `problem`). */
  | { type: 'chat.helperStop'; chat: string; items: string[] }

/** Host → window. */
export type HelpersHostMessage = { type: 'chat.helpers'; chat: string; helpers: ChatHelper[] }
