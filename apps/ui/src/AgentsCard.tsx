/**
 * The card at the foot of the sidebar that speaks for the agents, only when there's
 * something to say:
 *
 * - nobody is signed in: "Connect your agents", which opens Settings;
 * - the account in use changed by itself (its sign-in ended): what happened, until you've
 *   seen it;
 * - the account in use is at its limit: when it's back (work stays on it: nothing moves
 *   to another account at a limit, which breaks the agents' rules).
 *
 * Otherwise it's folded away (the chats take its room). It opens and folds as the menus'
 * rows do (.yl-acc), keeping its last words while it folds. Styles: desktop.css.
 */
import { useState } from 'react'
import type { Agent, AgentId } from '@yolren/contracts'
import {
  accountOf,
  connected,
  logoFor,
  nameOf,
  settled,
  tightest,
  useAgents,
  useNow,
  when,
  type Agents,
} from './agents'
import { ProviderLogo } from './ProviderLogo'

/** Until when a switch has been seen (the newest `moved.at` dismissed), on this machine. */
const SEEN_KEY = 'yolren.agents.seen'

function loadSeen() {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0
  } catch {
    return 0
  }
}

type Words = {
  key: string
  logos: AgentId[]
  title: string
  line: string
  /** What its button does: open Settings (`open`), or just put the card away. */
  action: { label: string; open: boolean }
  /** The switch this is about, marked seen when the card is put away. */
  at?: number
}

/** How many agents the card names, and how many logos it shows, when there are more. */
const NAMED = 2
const LOGOS = 4

/** Agents' names for a line: "A or B", and "A, B or another agent" when there are more. */
const namesOf = (named: Agent[], of: number) =>
  of > named.length
    ? `${named.map((agent) => agent.name).join(', ')} or another agent`
    : named.map((agent) => agent.name).join(' or ')

/** An account's name, short enough for the sidebar: an address without its domain. */
const short = (agent: Agent, id: string) => {
  const account = accountOf(agent, id)
  return account ? nameOf(agent, account).replace(/@.*$/, '') : 'another account'
}

function wordsFor(state: Agents, seen: number, now: number): Words | null {
  const { agents } = state
  // The newest switch nobody has seen yet.
  const moved = agents
    .filter((agent) => agent.moved && agent.moved.at > seen)
    .sort((a, b) => b.moved!.at - a.moved!.at)[0]
  if (moved?.moved) {
    const { at, to } = moved.moved
    const base = { key: `moved-${at}`, logos: [moved.id], at, action: { label: 'OK', open: false } }
    return {
      ...base,
      title: `${moved.name} signed out`,
      line: `Now using ${short(moved, to)}.`,
    }
  }

  if (!connected(agents)) {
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
      action: { label: have.length ? 'Connect' : 'Set up', open: true },
    }
  }

  // The account in use is out: when it's back.
  for (const agent of agents) {
    const account = accountOf(agent)
    if (!account?.signedIn || (account.standing !== 'held' && account.standing !== 'spent'))
      continue
    const full = tightest(account)
    const back = account.until && account.until > now ? `Back ${when(account.until, now)}.` : ''
    return {
      key: `out-${agent.id}-${account.id}`,
      logos: [agent.id],
      title: `${agent.name} is at its limit`,
      line: `${short(agent, account.id)} used up its ${full?.label ?? 'limit'}. ${back}`.trim(),
      action: { label: 'Accounts', open: true },
    }
  }
  return null
}

export function AgentsCard({ onOpen }: { onOpen: () => void }) {
  const state = useAgents()
  const now = useNow()
  const [seen, setSeen] = useState(loadSeen)
  const words = wordsFor(state, seen, now)
  // What it said last stays while it folds away.
  const [last, setLast] = useState<Words | null>(null)
  if (words && (words.key !== last?.key || words.line !== last.line)) setLast(words)
  const shown = words ?? last

  const press = () => {
    if (!shown) return
    if (shown.at) {
      setSeen(shown.at)
      try {
        localStorage.setItem(SEEN_KEY, String(shown.at))
      } catch {
        // Not kept: it shows again next time.
      }
    }
    if (shown.action.open) onOpen()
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
              onClick={press}
            >
              {shown.action.label}
            </button>
          </section>
        )}
      </div>
    </div>
  )
}
