/**
 * A chat that works until a command passes (`/until pnpm test`), on TasteCode's server: after
 * each turn the command runs, and while it fails its output goes to the agent, a set number
 * of times at most. Where it stands is part of the chat (`ChatInfo.until`).
 */

export type ChatUntil = {
  command: string
  /** How often the agent is sent back to work at most, and how often it was. */
  rounds: number
  round: number
  /** The agent works, the command runs, or it waits for your next message (after a Stop,
      a plan or a turn that failed). */
  phase: 'working' | 'checking' | 'paused'
  /** Since when it stands so. */
  since: number
}

export type UntilClientMessage =
  /** Works until `command` passes; what goes wrong is said in the chat. */
  | { type: 'chat.setUntil'; chat: string; command: string; rounds?: number }
  | { type: 'chat.stopUntil'; chat: string }
