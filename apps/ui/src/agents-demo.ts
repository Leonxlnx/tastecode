/**
 * A stand-in for the host's agents service, for a plain browser (where there's no host):
 * the same messages in, the same state out, with example accounts and made-up limits, so
 * the sidebar's card, Settings and the profile menu can be seen and tried. Nothing here
 * runs in the desktop app.
 *
 * It starts with nobody signed in. Signing in takes a moment and then succeeds. Adding a
 * second account to an agent plays a limit: a few seconds on, the first runs out of its
 * 5-hour limit (work stays on it: nothing moves to another account by itself).
 */
import type { Agent, AgentAccount, AgentModel, ClientMessage } from '@yolren/contracts'

const HOUR = 3_600_000
const PEOPLE = ['you@example.com', 'work@example.com', 'studio@example.com']
const PLANS: Record<string, string[]> = { claude: ['Max', 'Pro', 'Max'], codex: ['Plus', 'Pro'] }
const USED: [session: number, week: number][] = [
  [38, 22],
  [9, 61],
  [72, 14],
]

/** The example agents' models: names only, every level of effort. */
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const demoModels = (names: string[]): AgentModel[] =>
  names.map((name, at) => ({
    id: name.toLowerCase().replace(/\s+/g, '-'),
    name,
    efforts: LEVELS,
    effort: 'high',
    ...(at === 0 ? { default: true } : {}),
  }))

export function startDemo(tell: (agents: Agent[]) => void) {
  const blank = (id: string, builtIn: boolean): AgentAccount => ({
    id,
    builtIn,
    signedIn: false,
    limits: [],
    standing: 'off',
  })
  const agents: Agent[] = [
    {
      id: 'claude',
      name: 'Claude Code',
      installed: true,
      version: '2.1.336',
      active: 'default',
      chosen: 'default',
      accounts: [blank('default', true)],
      login: 'browser',
      can: { accounts: true },
      models: demoModels(['Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5']),
    },
    {
      id: 'codex',
      name: 'Codex',
      installed: true,
      version: '0.99.1',
      active: 'default',
      chosen: 'default',
      accounts: [blank('default', true)],
      login: 'browser',
      can: { accounts: true },
      models: demoModels(['GPT-5.6 Sol', 'GPT-5.6 Terra']),
    },
  ]
  const timers = new Map<AgentAccount, number>()
  const say = () => tell(structuredClone(agents))

  function finish(agent: Agent, account: AgentAccount) {
    const nth = agent.accounts.indexOf(account)
    const [session, week] = USED[nth % USED.length]!
    const plans = PLANS[agent.id] ?? ['Pro']
    delete account.signingIn
    Object.assign(account, {
      signedIn: true,
      email: PEOPLE[nth % PEOPLE.length]!,
      plan: plans[nth % plans.length]!,
      standing: 'ready',
      readAt: Date.now(),
      limits: [
        {
          id: 'five_hour',
          label: '5-hour limit',
          kind: 'session',
          percent: session,
          resetsAt: Date.now() + 2.7 * HOUR,
        },
        {
          id: 'seven_day',
          label: 'Weekly',
          kind: 'week',
          percent: week,
          resetsAt: Date.now() + 100 * HOUR,
        },
      ],
    } satisfies Partial<AgentAccount>)
    say()
    // A second account: soon the first runs out (and work stays on it).
    if (nth === 1) window.setTimeout(() => runOut(agent), 4000)
  }

  function runOut(agent: Agent) {
    const [first, second] = agent.accounts
    const session = first?.limits[0]
    if (!first?.signedIn || !second?.signedIn || !session) return
    session.percent = 100
    first.standing = 'held'
    first.until = session.resetsAt!
    say()
  }

  function signIn(agent: Agent, account: AgentAccount) {
    account.signingIn = 'starting'
    say()
    const step = window.setTimeout(() => {
      account.signingIn = 'browser'
      say()
      timers.set(
        account,
        window.setTimeout(() => finish(agent, account), 1600),
      )
    }, 500)
    timers.set(account, step)
  }

  /** Work goes elsewhere once `gone` can't take it. */
  function leave(agent: Agent, gone: AgentAccount) {
    const next = agent.accounts.find((each) => each !== gone && each.signedIn) ?? agent.accounts[0]!
    if (agent.active === gone.id) agent.active = next.id
    if (agent.chosen === gone.id) agent.chosen = next.id
  }

  window.setTimeout(say, 300)

  return (message: ClientMessage) => {
    if (!('agent' in message)) return
    const agent = agents.find((each) => each.id === message.agent)
    if (!agent) return
    if (message.type === 'agents.add') {
      const account = blank(Math.random().toString(16).slice(2, 10), false)
      agent.accounts.push(account)
      return signIn(agent, account)
    }
    if (!('account' in message)) return
    const account = agent.accounts.find((each) => each.id === message.account)
    if (!account) return
    window.clearTimeout(timers.get(account))
    if (message.type === 'agents.signIn') return signIn(agent, account)
    if (message.type === 'agents.cancelSignIn') delete account.signingIn
    if (message.type === 'agents.use') {
      agent.active = agent.chosen = account.id
      delete agent.moved
    }
    if (message.type === 'agents.signOut') {
      Object.assign(account, blank(account.id, account.builtIn), { email: account.email })
      leave(agent, account)
    }
    if (message.type === 'agents.remove') {
      agent.accounts = agent.accounts.filter((each) => each !== account)
      leave(agent, account)
    }
    say()
  }
}
