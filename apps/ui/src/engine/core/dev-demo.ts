/**
 * The in-memory demo server (from the classic client's sandbox) as a transport: seeded projects and chats, and
 * a scripted agent that answers a message as the real server would push it. Loaded only by a
 * build that asks for it (`VITE_ENGINE_TRANSPORT=demo`), to try the engine with no server.
 */
import { DemoTransport } from '../lib/demo/demo-transport.js'
import type { Transport } from './dev'

/** `?limit=<minutes>` in the address: the sandbox's Claude Code starts at a full limit that
    resets that many minutes later, with a turn stopped at it. */
const limitMinutes = (): number | undefined => {
  if (typeof location === 'undefined') return undefined
  const minutes = Number(new URLSearchParams(location.search).get('limit'))
  return Number.isFinite(minutes) && minutes > 0 ? minutes : undefined
}

export const demoTransport = (): Transport => {
  const minutes = limitMinutes()
  return new DemoTransport(minutes === undefined ? {} : { usageResetMs: minutes * 60_000 })
}
