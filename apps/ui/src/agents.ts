import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Agent, AgentAccount, AgentId, AgentLimit, ClientMessage } from '@yolren/contracts'
import { markOf } from './brands'
import { limitName } from './engine/agents/limit-words'
import { accountUnread, isElapsed, planLimits } from './engine/agents/limits'
import { markUrl, warmMarks } from './engine/agents/logos'
import { agentOrder } from './features/agentset/order'
import { placeTag } from './features/notify/places'
import { knowSpent, tellNote, untell } from './features/notify/tell'
import { host } from './host'
import { CLOCK, WORDS } from './locale'
import { isMainWindow } from './windowKind'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type Agents = {
  known: boolean
  /** The first full roster is in (`agents.state`'s `complete`): every agent looked for and
      every sign-in asked. Until then the chat box neither sends nor picks a model (models.ts).
      Once in, it stays in. */
  complete: boolean
  agents: Agent[]
  /** The providers this build offers (`agents.state`'s `offered`); absent: the host can't
      say, so every provider counts as offered. */
  offered?: readonly string[]
}

let state: Agents = {
  known: false,
  complete: false,
  agents: [],
}
const listeners = new Set<() => void>()

const out = (account: AgentAccount | undefined) =>
  account?.signedIn === true && (account.standing === 'held' || account.standing === 'spent')

/** Every account this chat's agent could run as is used up. */
knowSpent((chat) => {
  const accounts = state.agents.find((one) => one.id === chat.agent)?.accounts ?? []
  return accounts.some(out) && !accounts.some((one) => one.signedIn && !out(one))
})

/**
 * An account that was ready and now isn't (a window every model shares is full) is told as a chat
 * that stops on an error is, once, by the main window; ready again, it is taken back.
 * One whose limits weren't read yet (`unknown`, as the roster fills in) says nothing.
 */
function tellLimits(was: Agent[], now: Agent[]) {
  if (!isMainWindow()) return
  for (const agent of now)
    for (const account of agent.accounts) {
      const before = was
        .find((one) => one.id === agent.id)
        ?.accounts.find((one) => one.id === account.id)
      const tag = placeTag('accounts', `${agent.id}/${account.id}`)
      if (account.standing === 'ready' && out(before)) untell(tag)
      if (!out(account) || before?.standing !== 'ready') continue
      const full = tightest(account)
      const back = account.until ?? full?.resetsAt
      tellNote({
        tag,
        kind: 'failed',
        title: `${agent.name} reached its limit`,
        body: `${shortNameOf(agent, account)} has reached its ${limitName(full?.label)}.${back ? ` Back ${when(back)}.` : ''}`,
      })
    }
}

const inOrder = agentOrder()

function set(agents: Agent[], complete = true, offered?: readonly string[]) {
  if (state.known) tellLimits(state.agents, agents)
  const all = state.complete || complete
  state = {
    known: true,
    complete: all,
    agents: inOrder(agents, all),
    ...(offered ? { offered } : {}),
  }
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
    const marks = message.agents.map((agent) => logoKey(agent)).filter((key) => !markOf(key))
    shown = shown
      .then(() => warmMarks(marks))
      .catch(() => {
        // Not drawn: those agents go without a mark.
      })
      .then(() => set(message.agents, message.complete !== false, message.offered))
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

/** A yes or no about the agents, for a row that is to draw again only when the answer changes. */
export const useAgentsSay = (ask: (agents: Agents) => boolean) =>
  useSyncExternalStore(subscribe, () => ask(state))

/**
 * Whether the agent's account (none: the one in use) is full by its readings (`held` or
 * `spent`), asked only where `ask` holds. A yes/no, so a turn that asks re-renders only when
 * the answer changes, not on every roster the engine sends.
 *
 * Limits nobody has read since the app started are asked for here: some agents' are read only
 * where they show, and a turn that stopped at its limit before a restart would look like any
 * other that failed.
 */
export function useAccountOut(
  agent: AgentId | undefined,
  account: string | undefined,
  ask: boolean,
) {
  const unread = useSyncExternalStore(subscribe, () => {
    const found = ask ? state.agents.find((one) => one.id === agent) : undefined
    const own = found?.accounts.find((one) => one.id === (account ?? found.active))
    return found && own && accountUnread(found, own) ? own.id : undefined
  })
  useEffect(() => {
    if (agent && unread !== undefined) readLimits(agent, unread)
  }, [agent, unread])
  return useSyncExternalStore(subscribe, () => {
    if (!ask || !agent) return false
    const found = state.agents.find((one) => one.id === agent)
    return out(found?.accounts.find((one) => one.id === (account ?? found.active)))
  })
}

/**
 * Whether the agent's account (none: the one in use) says it is signed out, asked only where
 * `ask` holds. A yes/no, as `useAccountOut`.
 */
export function useAccountSignedOut(
  agent: AgentId | undefined,
  account: string | undefined,
  ask: boolean,
) {
  return useSyncExternalStore(subscribe, () => {
    if (!ask || !agent) return false
    const found = state.agents.find((one) => one.id === agent)
    const own = found?.accounts.find((one) => one.id === (account ?? found.active))
    return own?.signedIn === false
  })
}

/** The agents as last heard, outside React (models.ts reads its models from them). */
export const agentsNow = () => state

export function useNow(every = 30_000) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every)
    return () => window.clearInterval(timer)
  }, [every])
  return now
}

export const refreshAgents = () => send({ type: 'agents.refresh', now: true })
/** Reads one account's limits for a view that shows them. Light: only that account, and the
    server answers with what it has just read. */
export const readLimits = (agent: AgentId, account: string) =>
  send({ type: 'agents.readLimits', agent, account })
export const addAccount = (agent: AgentId) => send({ type: 'agents.add', agent })
export const removeAccount = (agent: AgentId, account: string) =>
  send({ type: 'agents.remove', agent, account })
export const chooseAccount = (agent: AgentId, account: string) =>
  send({ type: 'agents.use', agent, account })
export const signIn = (agent: AgentId, account: string) =>
  send({ type: 'agents.signIn', agent, account })
export const cancelSignIn = (agent: AgentId, account: string) =>
  send({ type: 'agents.cancelSignIn', agent, account })
export const typeSignIn = (agent: AgentId, account: string, data: string) =>
  send({ type: 'agents.signInInput', agent, account, data })
export const sizeSignIn = (agent: AgentId, account: string, cols: number, rows: number) =>
  send({ type: 'agents.signInResize', agent, account, cols, rows })
export const signOut = (agent: AgentId, account: string) =>
  send({ type: 'agents.signOut', agent, account })
/** Spends one of the account's limit resets: only from ResetButton's confirmed click. */
export const spendReset = (agent: AgentId, account: string) =>
  send({ type: 'agents.reset', agent, account })
/** Opens the account's own agent at its limit-reset dialog, in a terminal: only from the
    person's click on "Reset in <agent>" (ResetInAgent.tsx). The app types nothing into it. */
export const openReset = (agent: AgentId, account: string) =>
  send({ type: 'agents.openReset', agent, account })

export const isOut = (account: AgentAccount) =>
  account.standing === 'held' || account.standing === 'spent'

export const resetsLeft = (count: number) => (count === 1 ? '1 reset' : `${count} resets`)

const LEGACY_LOGO: Record<string, string> = { claude: 'anthropic', codex: 'openai' }
const logoKey = (agent: Pick<Agent, 'id' | 'logo'> | undefined) =>
  agent?.logo ?? LEGACY_LOGO[agent?.id ?? ''] ?? ''
/** Each agent's logo (brands.ts), by the agent's `logo`; one without a picture there gets
    TasteCode's mark for it (or its generic one). */
export const logoFor = (agent: Pick<Agent, 'id' | 'logo'> | undefined) => {
  const key = logoKey(agent)
  return markOf(key) ?? markUrl(key)
}

export const connected = (agents: Agent[]) =>
  agents.some((agent) => agent.accounts.some((account) => account.signedIn))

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

/** What an account is called without a name or an address: its plan, its agent, or new. */
function plainName(agent: Agent, account: AgentAccount) {
  if (account.signedIn) return planName(account.plan) || agent.name
  return account.builtIn ? agent.name : 'New account'
}

/** Whether an account goes by its plan, which is then not said a second time beside its name. */
export const calledByPlan = (account: AgentAccount) =>
  !!account.signedIn && !account.label && !account.email

/**
 * An account's name: the one the user gave it, else its address, its plan or its agent. Two
 * accounts of one agent that would read alike that way ("Max" twice) are told apart by a
 * number after it, in the order of the agent's accounts: "Max", "Max 2", "Max 3". A name or
 * an address the account has always wins, so the number stays put while the accounts do.
 */
export function nameOf(agent: Agent, account: AgentAccount) {
  if (account.label) return account.label
  if (account.email) return account.email
  const plain = plainName(agent, account)
  const at = agent.accounts.findIndex((one) => one.id === account.id)
  const place =
    1 +
    agent.accounts
      .slice(0, Math.max(at, 0))
      .filter((one) => !one.label && !one.email && plainName(agent, one) === plain).length
  return place > 1 ? `${plain} ${place}` : plain
}

/** An account's name where there is little room: an address goes without its "@…", unless
    another signed-in account of the agent with another address would then read the same. A
    name the user gave is never cut. */
export function shortNameOf(agent: Agent, account: AgentAccount) {
  const name = nameOf(agent, account)
  if (account.label || !account.email) return name
  const cut = (address: string) => address.replace(/@.*$/, '')
  const short = cut(name)
  const taken = agent.accounts.some((one) => {
    if (one.id === account.id || !one.signedIn) return false
    const other = nameOf(agent, one)
    return other !== name && (one.label ? other : cut(other)).toLowerCase() === short.toLowerCase()
  })
  return taken ? name : short
}

export { limitName }

/** The fullest limit of an account, the one it is told by. Of several that are full it is the one the
    account waits for (`until`): its name and the time said with it belong together. */
export function tightest(account: AgentAccount, now = Date.now()): AgentLimit | undefined {
  const shared = planLimits(account.limits).filter((limit) => !isElapsed(limit, now))
  return shared.reduce<AgentLimit | undefined>(
    (most, limit) =>
      !most ||
      limit.percent > most.percent ||
      (limit.percent === most.percent &&
        account.until !== undefined &&
        limit.resetsAt === account.until &&
        most.resetsAt !== account.until)
        ? limit
        : most,
    undefined,
  )
}

// The app speaks English: the names of days and months do too.
const clock = new Intl.DateTimeFormat(WORDS, CLOCK)
const day = new Intl.DateTimeFormat(WORDS, { weekday: 'long' })
const shortDay = new Intl.DateTimeFormat(WORDS, { weekday: 'short' })
const dated = new Intl.DateTimeFormat(WORDS, { day: 'numeric', month: 'short' })

/** From this many days ahead a weekday alone reads as this week's, so the date is said. */
const WEEKDAY_DAYS = 6

/** The calendar days from `now` to `date`, whatever the clocks did in between. */
function daysAhead(date: Date, now: number) {
  const from = new Date(now)
  const midnight = (one: Date) => Date.UTC(one.getFullYear(), one.getMonth(), one.getDate())
  return (midnight(date) - midnight(from)) / 86_400_000
}

export function when(at: number, now = Date.now(), short = false) {
  const date = new Date(Math.round(at / 60_000) * 60_000)
  const days = daysAhead(date, now)
  if (days === 0) return clock.format(date)
  if (days >= WEEKDAY_DAYS) return `${dated.format(date)}, ${clock.format(date)}`
  return `${(short ? shortDay : day).format(date)} ${clock.format(date)}`
}

/** `short`: where a line is narrow, the day is "Mon". */
export function resets(at: number | undefined, now = Date.now(), short = false) {
  if (!at) return ''
  const mins = Math.round((at - now) / 60_000)
  if (mins < 1) return 'Resets in under a minute'
  if (mins < 60) return `Resets in ${mins} min`
  if (mins < 24 * 60) return `Resets in ${Math.floor(mins / 60)}h ${mins % 60}m`
  return `Resets ${when(at, now, short)}`
}

/** A plan as its agent's own site writes it: a tool that says `max` or `free_workspace` means
    Max and Free workspace; a name with capitals of its own (SuperGrok) stays as it is. */
export const planName = (plan: string | undefined) =>
  !plan || /[A-Z]/.test(plan)
    ? (plan ?? '')
    : (plan[0]!.toUpperCase() + plan.slice(1)).replaceAll('_', ' ')
