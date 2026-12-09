/**
 * The agents (Claude Code, Codex): their accounts, each account's limits, and which account
 * work goes to, as the host knows them (its agents service asks the agents' own tools; work
 * stays on the account you chose, even at a limit). A small store outside React, read with
 * useAgents(), so the sidebar's card, Settings and the profile menu all show one state.
 *
 * The host is asked to read again when the window comes back to the front. In a plain
 * browser there's no host: a stand-in (agents-demo.ts, loaded only there) plays the part,
 * so the interface can be seen and tried.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Agent, AgentAccount, AgentId, AgentLimit, ClientMessage } from '@yolren/contracts'
import antigravityLogo from './assets/providers/antigravity-mono.png'
import claudeLogo from './assets/providers/claude-mono.png'
import cursorLogo from './assets/providers/cursor.png'
import devinLogo from './assets/providers/devin.png'
import grokLogo from './assets/providers/grok.png'
import openaiLogo from './assets/providers/openai.png'
import opencodeLogo from './assets/providers/opencode.png'
import { notifyLevel, showNotification } from './chat/store'
import { markUrl, warmMarks } from './engine/agents/logos'
import { host } from './host'

// Holds the window's state (and its line to the host): swapped in place by the dev
// server's hot update it would start over empty, so the chats and what's open in them
// vanished until a reload. A change here reloads the page instead (the host keeps it all).
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type Agents = {
  /** False until the host has said anything. */
  known: boolean
  /** The first full roster is in (`agents.state`'s `complete`): every agent looked for and
      every sign-in asked. Until then the chat box neither sends nor picks a model (models.ts).
      Once in, it stays in. */
  complete: boolean
  agents: Agent[]
}

let state: Agents = {
  known: false,
  complete: false,
  agents: [],
}
const listeners = new Set<() => void>()

const out = (account: AgentAccount | undefined) =>
  account?.signedIn === true && (account.standing === 'held' || account.standing === 'spent')

/**
 * An account that was ready and now isn't (a window every model shares is full): a system
 * notification, whatever the focus, in the main window only and unless notifications are off.
 * One whose limits weren't read yet (`unknown`, as the roster fills in) says nothing.
 */
function tellLimits(was: Agent[], now: Agent[]) {
  if (location.hash.startsWith('#side-chat') || notifyLevel() === 'off') return
  for (const agent of now)
    for (const account of agent.accounts) {
      const before = was
        .find((one) => one.id === agent.id)
        ?.accounts.find((one) => one.id === account.id)
      if (!out(account) || before?.standing !== 'ready') continue
      const full = tightest(account)
      const back = account.until ?? full?.resetsAt
      showNotification(
        `${agent.name} reached its limit`,
        `${nameOf(agent, account)} used up its ${full?.label.toLowerCase() ?? 'limit'}.${back ? ` Back ${when(back)}.` : ''} Chats on it stop until then.`,
        '',
      )
    }
}

function set(agents: Agent[], complete = true) {
  if (state.known) tellLimits(state.agents, agents)
  state = { known: true, complete: state.complete || complete, agents }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

let send: (message: ClientMessage) => void = (message) => host.send(message)

// The real agents wherever there's something to ask (the desktop host, or the engine and its
// server); the designer's example agents only in a plain browser's demo.
if (!host.demo) {
  // Marks without a picture here are drawn before the agents wearing them are shown, outside
  // any render (engine/agents/logos.ts); in order, so an older state never lands last.
  let shown = Promise.resolve()
  host.on((message) => {
    if (message.type !== 'agents.state') return
    const marks = message.agents.map((agent) => logoKey(agent)).filter((key) => !LOGOS[key])
    shown = shown
      .then(() => warmMarks(marks))
      .catch(() => {
        // Not drawn: those agents go without a mark.
      })
      .then(() => set(message.agents, message.complete !== false))
  })
  host.send({ type: 'agents.watch' })
  window.addEventListener('focus', () => host.send({ type: 'agents.refresh' }))
} else {
  const waiting: ClientMessage[] = []
  send = (message) => waiting.push(message)
  void import('./agents-demo').then(({ startDemo }) => {
    send = startDemo(set)
    waiting.forEach(send)
  })
}

export const useAgents = () => useSyncExternalStore(subscribe, () => state)

/** The agents as last heard, outside React (models.ts reads its models from them). */
export const agentsNow = () => state

/** The time now, kept current while something on screen says "resets in…". */
export function useNow(every = 30_000) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every)
    return () => window.clearInterval(timer)
  }, [every])
  return now
}

export const refreshAgents = () => send({ type: 'agents.refresh', now: true })
export const addAccount = (agent: AgentId) => send({ type: 'agents.add', agent })
export const removeAccount = (agent: AgentId, account: string) =>
  send({ type: 'agents.remove', agent, account })
export const chooseAccount = (agent: AgentId, account: string) =>
  send({ type: 'agents.use', agent, account })
export const signIn = (agent: AgentId, account: string) =>
  send({ type: 'agents.signIn', agent, account })
export const cancelSignIn = (agent: AgentId, account: string) =>
  send({ type: 'agents.cancelSignIn', agent, account })
export const signOut = (agent: AgentId, account: string) =>
  send({ type: 'agents.signOut', agent, account })

/** Each agent's logo: only its shape is used, painted in the text's colour. Keyed by the
    agent's `logo`; one without a picture here gets TasteCode's mark for it (or its generic
    one). */
const LOGOS: Record<string, string> = {
  anthropic: claudeLogo,
  openai: openaiLogo,
  grok: grokLogo,
  cursor: cursorLogo,
  opencode: opencodeLogo,
  antigravity: antigravityLogo,
  devin: devinLogo,
}
const LEGACY_LOGO: Record<string, string> = { claude: 'anthropic', codex: 'openai' }
const logoKey = (agent: Pick<Agent, 'id' | 'logo'> | undefined) =>
  agent?.logo ?? LEGACY_LOGO[agent?.id ?? ''] ?? ''
export const logoFor = (agent: Pick<Agent, 'id' | 'logo'> | undefined) => {
  const key = logoKey(agent)
  return LOGOS[key] ?? markUrl(key)
}

/** Someone is signed in to some agent. */
export const connected = (agents: Agent[]) =>
  agents.some((agent) => agent.accounts.some((account) => account.signedIn))

/** Every agent has been looked for and every account asked: what shows is an answer, not
    a wait. */
export const settled = ({ known, agents }: Agents) =>
  known &&
  agents.every(
    (agent) =>
      agent.installed === false ||
      (agent.installed === true &&
        agent.accounts.every((account) => account.signedIn !== null || account.problem)),
  )

export const accountOf = (agent: Agent, id = agent.active) =>
  agent.accounts.find((account) => account.id === id)

/** What an account is called: its address, else what it is. */
export function nameOf(agent: Agent, account: AgentAccount) {
  if (account.email) return account.email
  if (account.signedIn) return account.plan ?? agent.name
  return account.builtIn ? agent.name : 'New account'
}

/** The limit closest to running out, among those every model shares. */
export function tightest(account: AgentAccount): AgentLimit | undefined {
  const shared = account.limits.filter((limit) => limit.kind !== 'model')
  return shared.reduce<AgentLimit | undefined>(
    (most, limit) => (!most || limit.percent > most.percent ? limit : most),
    undefined,
  )
}

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { weekday: 'long' })

/** A moment ahead, as a time today ("14:20") or a day and time ("Saturday 10:00"). The
    agents' reset times come a fraction of a second off the minute, so it's rounded. */
export function when(at: number, now = Date.now()) {
  const date = new Date(Math.round(at / 60_000) * 60_000)
  const sameDay = new Date(now).toDateString() === date.toDateString()
  return sameDay ? clock.format(date) : `${day.format(date)} ${clock.format(date)}`
}

/** When a limit starts over, as a line under its bar. */
export function resets(at: number | undefined, now = Date.now()) {
  if (!at) return ''
  const mins = Math.round((at - now) / 60_000)
  if (mins < 1) return 'Resets in under a minute'
  if (mins < 60) return `Resets in ${mins} min`
  if (mins < 24 * 60) return `Resets in ${Math.floor(mins / 60)}h ${mins % 60}m`
  return `Resets ${when(at, now)}`
}
