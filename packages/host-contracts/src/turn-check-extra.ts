/**
 * Having another agent check what a turn changed, on TasteCode's server: the agent you pick
 * reads the changes and is told no to all it asks for, and what it found stands under the
 * turn, from where you can send it on to the chat's agent. It starts only when you ask for it,
 * and uses that agent's plan.
 */
import type { AgentId } from './index'

/** One check of a turn, as it stands. */
export type ChatCheck = {
  /** Its row's id on the server, which stopping it names. */
  id: string
  /** The agent that checks, and its model when one was named. */
  agent: AgentId
  model?: string
  state: 'running' | 'done' | 'failed' | 'stopped'
  /** While it runs: it waits until fewer agents work at once. */
  queued?: true
  /** When it started, and how long it took once it ended. */
  at: number
  ms?: number
  /** What it found (Markdown), or why it failed. */
  report?: string
  /** Files it changed all the same, where your own rules for that agent let it. */
  changed?: string[]
}

export type TurnCheckClientMessage =
  /** Has an agent check a turn (`turn`: its end's item id): answered with `chat.checkStarted`,
      then told on the turn's own item (`checks`). */
  | {
      type: 'chat.check'
      id: string
      chat: string
      turn: string
      agent: AgentId
      model?: string
      effort?: string
    }
  /** Stops a check (`check`: its id). */
  | { type: 'chat.stopCheck'; chat: string; check: string }

export type TurnCheckHostMessage =
  /** A check started, or why it could not. */
  { type: 'chat.checkStarted'; id: string; ok: boolean; error?: string }
