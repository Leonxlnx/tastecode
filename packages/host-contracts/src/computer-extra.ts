/**
 * Computer use: an agent seeing this computer's screen and working its mouse and keyboard
 * through TasteCode's own tools. The window shows and changes whether it is on (Settings ›
 * Agents), shows which chat uses the computer now, and stops it. Each chat's question before
 * its first action is an ordinary ask in the chat. Answered by the engine from the server
 * (`computerUse.*` there).
 */

/** What's asked of computer use, for what's under way (`busy`) and what didn't happen
    (`failed`). `read`: asking the server how it stands. */
export type ComputerUseAction = 'read' | 'enable' | 'disable' | 'stop'

/** Computer use as it stands, told whole on every change (`computer.state`). */
export type ComputerUseState = {
  /** False until the server has said how it stands. */
  known: boolean
  /** This computer can do it (Windows for now). False: Settings leaves it out. */
  available: boolean
  /** Turned on: agents get the tools, and each chat asks before its first action. */
  enabled: boolean
  /** The chats that use the computer right now (the window's chat ids), and since when. */
  using: { chat: string; since: number }[]
  /** What's being done now. */
  busy?: ComputerUseAction
  /** The last thing asked that didn't happen, and why (the server's words). Cleared by the
      next thing asked. */
  failed?: { action: ComputerUseAction; error: string }
}

/** Window → engine. */
export type ComputerClientMessage =
  /** Start hearing about computer use: answered with `computer.state` at once, and again on
      every change, until the window goes. */
  | { type: 'computer.watch' }
  /** Computer use on or off. Off ends every chat's use of the computer at once. */
  | { type: 'computer.enable'; on: boolean }
  /** Stops a chat's use of the computer: the action under way, its permission, its turn. */
  | { type: 'computer.stop'; chat: string }
  /** Stops every chat's use of the computer. */
  | { type: 'computer.stopAll' }

/** Engine → window. */
export type ComputerHostMessage = { type: 'computer.state'; computer: ComputerUseState }
