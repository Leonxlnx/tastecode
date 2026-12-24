/**
 * The main window's watch over armed chats (resume.ts): every few seconds while one is armed,
 * it asks `decide` and sends what is due, in the chat, on the chat's own account. Chats armed
 * while this window was closed past their time are not sent late (`missed`): their card asks.
 */
import type { ChatSetup } from '@yolren/contracts'
import { agentsNow, refreshAgents } from '../agents'
import { armedNow, CONTINUE, fireDue, type Armed, type Look } from './resume'
import { withTier } from './setupTier'
import './tierResolver'
import { chatNow, openChat, sendMessage } from './store'

/** How often an armed chat is looked at (the designer's card ticks every 5 s while armed). */
const EVERY_MS = 5_000

export function lookAt(chat: string, entry: Armed, now: number, started: number): Look {
  const { summary, data } = chatNow(chat)
  const info = data?.info ?? null
  return {
    now,
    started,
    agents: agentsNow().agents,
    chatAgent: info?.setup.agent,
    chatAccount: info?.account,
    busy: summary?.state === 'running',
    // One that is gone has nothing left to continue.
    newer: !!data?.missing || newer(data, entry),
    unread: !data?.loaded || !!data.failed,
  }
}

/** Something came after the stopped turn: a message, or another turn. */
function newer(data: ReturnType<typeof chatNow>['data'], entry: Armed) {
  const last = data?.items.findLast((item) => item.kind === 'turn' || item.kind === 'user')
  return !!last && last.id !== entry.turn
}

let started: number | undefined

export function startResumes() {
  if (started !== undefined) return
  started = Date.now()
  const at = started
  let running = false
  const tick = () => {
    if (running || Object.keys(armedNow()).length === 0) return
    running = true
    void fireDue({
      look: (chat, entry) => lookAt(chat, entry, Date.now(), at),
      send: (chat: string, setup: ChatSetup) =>
        sendMessage(chat, [{ text: CONTINUE }], withTier(setup)),
      read: openChat,
      refresh: refreshAgents,
    }).finally(() => {
      running = false
    })
  }
  window.setInterval(tick, EVERY_MS)
  tick()
}
