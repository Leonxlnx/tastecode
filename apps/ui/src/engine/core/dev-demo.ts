/**
 * The in-memory demo server (from the classic client's sandbox) as a transport: seeded projects and chats, and
 * a scripted agent that answers a message as the real server would push it. Loaded only by a
 * build that asks for it (`VITE_ENGINE_TRANSPORT=demo`), to try the engine with no server.
 */
import { DEMO_KEPT, type DemoKept } from '../lib/demo/demo-memories.js'
import { DEMO_CHATS, type DemoChats } from '../lib/demo/demo-server.js'
import { DemoTransport } from '../lib/demo/demo-transport.js'
import type { Transport } from './dev'

/** `?limit=<minutes>` in the address: the sandbox's Claude Code starts at a full limit that
    resets that many minutes later, with a turn stopped at it. */
const limitMinutes = (): number | undefined => {
  if (typeof location === 'undefined') return undefined
  const minutes = Number(new URLSearchParams(location.search).get('limit'))
  return Number.isFinite(minutes) && minutes > 0 ? minutes : undefined
}

/** `?accounts=<how many>` in the address: the sandbox's Claude Code has that many accounts (up
    to three), to look at a chat that moves between them. */
const accounts = (): number | undefined => {
  if (typeof location === 'undefined') return undefined
  const asked = Number(new URLSearchParams(location.search).get('accounts'))
  return Number.isFinite(asked) && asked > 1 ? asked : undefined
}

/** `?chats=<which>` in the address: the sandbox has none, one, busy ones or long titles. */
const chats = (): DemoChats | undefined => {
  if (typeof location === 'undefined') return undefined
  const asked = new URLSearchParams(location.search).get('chats')
  return DEMO_CHATS.find((one) => one === asked)
}

/** `?memories=<which>` in the address: the sandbox remembers nothing yet, or as much as it can. */
const memories = (): DemoKept | undefined => {
  if (typeof location === 'undefined') return undefined
  const asked = new URLSearchParams(location.search).get('memories')
  return DEMO_KEPT.find((one) => one === asked)
}

/** `?folders` in the address: more projects, in folders, with what agents should know there. */
const folders = (): boolean =>
  typeof location !== 'undefined' && new URLSearchParams(location.search).has('folders')

export const demoTransport = (): Transport => {
  const minutes = limitMinutes()
  const which = chats()
  const many = accounts()
  const kept = memories()
  return new DemoTransport({
    ...(minutes === undefined ? {} : { usageResetMs: minutes * 60_000 }),
    ...(which ? { chats: which } : {}),
    ...(many === undefined ? {} : { accounts: many }),
    ...(kept ? { memories: kept } : {}),
    ...(folders() ? { folders: true } : {}),
  })
}
