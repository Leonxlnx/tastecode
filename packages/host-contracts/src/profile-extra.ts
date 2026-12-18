/**
 * The profile page (the designer's `551b32f`): the user's name and picture, kept by the desktop
 * host in the app's own data folder (`profile.json`), and totals over the chats TasteCode's
 * server keeps, answered by the engine from the server's `profile.stats`. His host's figures
 * that the server's store doesn't hold (time worked, prices, files changed, pull requests) are
 * not part of it.
 */
import type { AgentId } from './index'

/** The user's name and picture. A picture is a `data:image/png|jpeg|webp;base64,` URL. */
export type Profile = { name: string; picture?: string }

/** One day's turns, `YYYY-MM-DD` in the window's time zone. */
export type ProfileDay = { day: string; turns: number }

export type ProfileStats = {
  /** Chats in the sidebar. */
  chats: number
  /** Turns of every chat, side chats included. */
  turns: number
  /** Messages the user sent. */
  messages: number
  tokens: { in: number; out: number }
  /** When the oldest chat was started (Unix ms). */
  first?: number
  days: ProfileDay[]
  /** Per agent (a source id, as `Agent.id`) and account (as `AgentAccount.id`). */
  accounts: { agent: AgentId; account: string; chats: number; turns: number; tokens: number }[]
  /** Tokens per model, where the agent named it. */
  models: { agent: AgentId; model: string; chats: number; tokens: number }[]
}

export type ProfileClientMessage =
  | { type: 'profile.watch' }
  | { type: 'profile.save'; profile: Profile }
  | { type: 'profile.stats'; id: string }

export type ProfileHostMessage =
  | { type: 'profile.state'; profile: Profile }
  | { type: 'profile.stats'; id: string; stats?: ProfileStats; error?: string }
