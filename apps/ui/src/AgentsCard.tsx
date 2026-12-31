import { useState } from 'react'
import type { Agent, AgentAccount, AgentId, AgentLimit } from '@yolren/contracts'
import {
  accountOf,
  limitName,
  logoFor,
  resets,
  shortNameOf,
  settled,
  tightest,
  useAgents,
  useNow,
  when,
  type Agents,
} from './agents'
import { canRun } from './models'
import { CloseIcon } from './pages/NavIcons'
import { ProviderLogo } from './ProviderLogo'

const SEEN_KEY = 'yolren.agents.seen'
const NEAR_KEY = 'yolren.agents.near'
/** Used this much, a limit is near: the share the figures in the menus change colour at. */
const NEAR = 80
const HOUR = 3_600_000

function loadSeen() {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0
  } catch {
    return 0
  }
}

/** The near limits you said OK to and the reached ones you closed, by agent, account and limit,
    and when each starts over. */
type Told = Record<string, number>

function loadTold(): Told {
  try {
    return JSON.parse(localStorage.getItem(NEAR_KEY) ?? '{}') as Told
  } catch {
    return {}
  }
}

type Words = {
  key: string
  logos: AgentId[]
  title: string
  line: string
  /** `open`: the page of Settings it leads to; without one it closes the card. */
  action: { label: string; open?: 'accounts' | 'agents' }
  at?: number
  /** What closing it, by OK or its cross, is remembered as. */
  told?: Told
}

/** How many agents the card names, and how many logos it shows, when there are more. */
const NAMED = 2
const LOGOS = 4

/** Agents' names for a line: "A or B", and "A, B or another agent" when there are more. */
const namesOf = (named: Agent[], of: number) =>
  of > named.length
    ? `${named.map((agent) => agent.name).join(', ')} or another agent`
    : named.map((agent) => agent.name).join(' or ')

const short = (agent: Agent, id: string) => {
  const account = accountOf(agent, id)
  return account ? shortNameOf(agent, account) : 'another account'
}

/** Whether a limit was told of already. The same one after it started over early (a reset was
    spent) is a new one, and so is an account held for longer than was said. */
function heard(told: Told, key: string, resetsAt: number | undefined, now: number) {
  const until = told[key]
  return until !== undefined && now < until && (resetsAt ?? 0) < until + HOUR
}

/** The limits every chat of the account counts against, and has nearly used up. */
const nearLimits = (account: AgentAccount, now: number) =>
  account.limits.filter(
    (limit) =>
      limit.kind !== 'model' &&
      limit.percent >= NEAR &&
      !(limit.resetsAt !== undefined && limit.resetsAt <= now),
  )

/**
 * A word before an agent's limit ends a turn: once for each time the limit fills, and only
 * while no other account of the agent has room to carry on in.
 */
function nearFor(agent: Agent, told: Told, now: number): Words | null {
  const account = accountOf(agent)
  if (!account?.signedIn || account.standing !== 'ready') return null
  const near = nearLimits(account, now)
  const keyOf = (limit: AgentLimit) => `${agent.id}/${account.id}/${limit.id}`
  const known = (limit: AgentLimit) => heard(told, keyOf(limit), limit.resetsAt, now)
  const limit = tightest({ ...account, limits: near.filter((one) => !known(one)) }, now)
  if (!limit) return null
  const roomy = agent.accounts.some(
    (other) =>
      other.id !== account.id &&
      other.signedIn &&
      other.standing === 'ready' &&
      !nearLimits(other, now).length,
  )
  if (roomy) return null
  const used = `${short(agent, account.id)} has used ${Math.floor(limit.percent)}% of its ${limitName(limit.label)}.`
  return {
    key: `near-${keyOf(limit)}`,
    logos: [agent.id],
    title: `${agent.name} is near its limit`,
    line: `${used} ${limit.resetsAt ? `${resets(limit.resetsAt, now)}.` : ''}`.trim(),
    action: { label: 'OK' },
    told: Object.fromEntries(near.map((one) => [keyOf(one), one.resetsAt ?? now + 24 * HOUR])),
  }
}

function wordsFor(state: Agents, seen: number, told: Told, now: number): Words | null {
  const { agents } = state
  const moved = agents
    .filter((agent) => agent.moved && agent.moved.at > seen)
    .sort((a, b) => b.moved!.at - a.moved!.at)[0]
  if (moved?.moved) {
    const { at, to } = moved.moved
    const base = { key: `moved-${at}`, logos: [moved.id], at, action: { label: 'OK' } }
    return {
      ...base,
      title: `${moved.name} signed out`,
      line: `Now using ${short(moved, to)}.`,
    }
  }

  // Only while no chat source can take a chat (the chat box's own rule, `canRun`): a source
  // whose sign-in its tool couldn't tell, as a custom harness's or an agent's can be, still runs.
  if (!agents.some(canRun)) {
    if (!settled(state)) return null
    const have = agents.filter((agent) => agent.installed)
    const waiting = agents.some((agent) => agent.accounts.some((account) => account.signingIn))
    // The card was drawn for two agents: it names the first two and shows a few logos.
    const named = (have.length ? have : agents).slice(0, NAMED)
    return {
      key: 'connect',
      logos: (have.length ? have : agents).slice(0, LOGOS).map((agent) => agent.id),
      title: 'Connect your agents',
      line: waiting
        ? 'Finish signing in in your browser.'
        : have.length
          ? `Sign in to ${namesOf(named, have.length)} to start.`
          : `Install ${namesOf(named, agents.length)}, then sign in here.`,
      action: have.length
        ? { label: 'Connect', open: 'accounts' }
        : { label: 'Set up', open: 'agents' },
    }
  }

  for (const agent of agents) {
    const account = accountOf(agent)
    if (!account?.signedIn || (account.standing !== 'held' && account.standing !== 'spent'))
      continue
    const key = `out-${agent.id}-${account.id}`
    if (heard(told, key, account.until, now)) continue
    const full = tightest(account, now)
    const back = account.until && account.until > now ? `Back ${when(account.until, now)}.` : ''
    return {
      key,
      logos: [agent.id],
      title: `${agent.name} is at its limit`,
      line: `${short(agent, account.id)} has reached its ${limitName(full?.label)}. ${back}`.trim(),
      action: { label: 'Accounts', open: 'accounts' },
      told: { [key]: account.until ?? now + 24 * HOUR },
    }
  }
  for (const agent of agents) {
    const near = nearFor(agent, told, now)
    if (near) return near
  }
  return null
}

export function AgentsCard({ onOpen }: { onOpen: (page: 'accounts' | 'agents') => void }) {
  const state = useAgents()
  const now = useNow()
  const [seen, setSeen] = useState(loadSeen)
  const [told, setTold] = useState(loadTold)
  const words = wordsFor(state, seen, told, now)
  const [last, setLast] = useState<Words | null>(null)
  if (words && (words.key !== last?.key || words.line !== last.line)) setLast(words)
  const shown = words ?? last

  const close = () => {
    if (!shown) return
    if (shown.at) {
      setSeen(shown.at)
      try {
        localStorage.setItem(SEEN_KEY, String(shown.at))
      } catch {}
    }
    if (shown.told) {
      const still = Object.entries(told).filter(([, until]) => until > now)
      const next = { ...Object.fromEntries(still), ...shown.told }
      setTold(next)
      try {
        localStorage.setItem(NEAR_KEY, JSON.stringify(next))
      } catch {}
    }
  }

  return (
    <div className="yl-acc yl-agents" data-open={words ? '' : undefined} inert={!words}>
      <div className="yl-acc__inner">
        {shown && (
          <section className="yl-agents__card" aria-label="Agents">
            <div className="yl-agents__logos" aria-hidden>
              {shown.logos.map((id) => (
                <ProviderLogo
                  key={id}
                  src={logoFor(state.agents.find((agent) => agent.id === id))}
                />
              ))}
            </div>
            <div className="yl-agents__title">{shown.title}</div>
            <div className="yl-agents__line">{shown.line}</div>
            <button
              className="yl-agents__go"
              data-quiet={shown.action.open ? undefined : ''}
              onClick={() => (shown.action.open ? onOpen(shown.action.open) : close())}
            >
              {shown.action.label}
            </button>
            {shown.action.open && shown.told && (
              <button className="yl-agents__close yl-hov" aria-label="Dismiss" onClick={close}>
                <CloseIcon size={14} />
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
