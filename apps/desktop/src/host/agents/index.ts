/**
 * The agents' accounts, for every window: who is signed in to Claude Code and Codex, each
 * account's limits, and which account work goes to: the one you chose. It changes by itself
 * only when that account can't run at all (removed, signed out); never at a limit
 * (policy.ts). One service for the whole host; windows watch it and all see the same state.
 *
 * It learns by asking the agents' own tools (claude.ts, codex.ts): every account when a
 * window first watches, again every POLL_MS and when a window comes to the front, and
 * right after a full window's reset. What it knew last run is shown at once (store.ts)
 * while the first answers come. An agent that doesn't answer keeps what was known.
 */
import type { Agent, AgentAccount, AgentId, ClientMessage, HostMessage } from '@yolren/contracts'
import type { Seat } from '../chat'
import { claude } from './claude'
import { locate, oneAtATime } from './cli'
import { codex } from './codex'
import type { Driver, Reading } from './driver'
import { decide, live, nextReset, standingOf, useFirst } from './policy'
import {
  accountDir,
  BUILT_IN,
  deleteAccount,
  load,
  newAccount,
  runDir,
  save,
  type KeptAccount,
  type KeptAgent,
} from './store'

/** Every account is read again this often while a window watches. */
const POLL_MS = 5 * 60_000
/** An account isn't read again sooner than this by itself, or than ASKED_MS when you ask. */
const GAP_MS = 60_000
const ASKED_MS = 10_000
/** After an agent's usage service refused, how long before it's asked again unasked. */
const REFUSED_MS = 10 * 60_000
/** How long after a window's reset the account is read again. */
const AFTER_RESET_MS = 5000
/** The most accounts one agent can have. */
const MOST = 12

type Account = KeptAccount & {
  builtIn: boolean
  problem?: string
  signingIn?: 'starting' | 'browser'
  /** Stops the sign-in under way. */
  cancel?: () => void
  askedAt: number
  refusedUntil: number
  reading?: Promise<void>
}

type Entry = {
  driver: Driver
  installed: boolean | null
  version?: string
  active: string
  chosen: string
  accounts: Account[]
  moved?: NonNullable<Agent['moved']>
}

const fresh = (kept: KeptAccount): Account => ({
  ...kept,
  builtIn: kept.id === BUILT_IN,
  askedAt: 0,
  refusedUntil: 0,
})

const why = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 160)

export function agentsService() {
  const kept = load()
  const entries: Entry[] = [claude, codex].map((driver) => {
    const was: KeptAgent | undefined = kept.agents[driver.id]
    const accounts = (was?.accounts ?? []).map(fresh)
    // The agent's own account is always there, first.
    if (!accounts.some((account) => account.builtIn))
      accounts.unshift(fresh({ id: BUILT_IN, signedIn: null, limits: [] }))
    accounts.sort((a, b) => Number(b.builtIn) - Number(a.builtIn))
    return {
      driver,
      installed: null,
      ...(was?.version ? { version: was.version } : {}),
      active: was?.active ?? BUILT_IN,
      chosen: was?.chosen ?? BUILT_IN,
      accounts,
    }
  })

  const watchers = new Set<(message: HostMessage) => void>()
  let poll: NodeJS.Timeout | undefined
  let atReset: NodeJS.Timeout | undefined
  let telling = false
  let saving: NodeJS.Timeout | undefined

  const entryOf = (id: AgentId) => entries.find((entry) => entry.driver.id === id)
  const key = (entry: Entry, account: Account) => `${entry.driver.id}:${account.id}`
  const dirOf = (entry: Entry, account: Account) =>
    account.builtIn ? undefined : accountDir(entry.driver.id, account.id)

  function view(entry: Entry, now: number): Agent {
    return {
      id: entry.driver.id,
      name: entry.driver.name,
      installed: entry.installed,
      ...(entry.version ? { version: entry.version } : {}),
      active: entry.active,
      chosen: entry.chosen,
      accounts: entry.accounts.map((account): AgentAccount => {
        const { standing, until } = standingOf(account, now)
        return {
          id: account.id,
          builtIn: account.builtIn,
          signedIn: account.signedIn,
          ...(account.email ? { email: account.email } : {}),
          ...(account.plan ? { plan: account.plan } : {}),
          ...(account.org ? { org: account.org } : {}),
          ...(account.metered ? { metered: true } : {}),
          limits: account.limits.map((limit) => live(limit, now)),
          ...(account.readAt ? { readAt: account.readAt } : {}),
          standing,
          ...(until ? { until } : {}),
          ...(account.signingIn ? { signingIn: account.signingIn } : {}),
          ...(account.problem ? { problem: account.problem } : {}),
        }
      }),
      ...(entry.moved ? { moved: entry.moved } : {}),
    }
  }

  const state = (): HostMessage => {
    const now = Date.now()
    return { type: 'agents.state', agents: entries.map((entry) => view(entry, now)) }
  }

  /** Tells every window, once for however many changes came together. */
  function tell() {
    if (telling) return
    telling = true
    setImmediate(() => {
      telling = false
      const message = state()
      for (const send of watchers) send(message)
      awaitReset()
    })
  }

  function keep() {
    clearTimeout(saving)
    saving = setTimeout(keepNow, 400)
  }

  function keepNow() {
    clearTimeout(saving)
    const agents: Partial<Record<AgentId, KeptAgent>> = {}
    for (const entry of entries)
      agents[entry.driver.id] = {
        active: entry.active,
        chosen: entry.chosen,
        ...(entry.version ? { version: entry.version } : {}),
        accounts: entry.accounts.map((account) => ({
          id: account.id,
          signedIn: account.signedIn,
          ...(account.email ? { email: account.email } : {}),
          ...(account.plan ? { plan: account.plan } : {}),
          ...(account.org ? { org: account.org } : {}),
          ...(account.metered ? { metered: true } : {}),
          limits: account.limits,
          ...(account.readAt ? { readAt: account.readAt } : {}),
        })),
      }
    save({ agents })
  }

  /**
   * Puts the account in use right after anything changed: one that's gone gives way to the
   * one you chose, and one that can't run (signed out) to the next with room. A limit never
   * moves it.
   */
  function settle(entry: Entry) {
    const has = (id: string) => entry.accounts.some((account) => account.id === id)
    if (!has(entry.chosen)) entry.chosen = has(entry.active) ? entry.active : BUILT_IN
    // Work is on the one you chose (a limit once moved it off; one kept from then goes back).
    entry.active = entry.chosen
    const move = decide({ accounts: entry.accounts, active: entry.active, now: Date.now() })
    if (!move) return
    const from = entry.active
    // Signed out, there's nothing to come back to: the new one is the one in use for good.
    entry.active = entry.chosen = move.to
    entry.moved = { at: Date.now(), from, to: move.to, why: move.why }
  }

  function take(entry: Entry, account: Account, reading: Reading) {
    const other = Boolean(reading.email && account.email && reading.email !== account.email)
    account.signedIn = reading.signedIn
    delete account.problem
    for (const field of ['email', 'plan', 'org'] as const) {
      const value = reading[field]
      if (value) account[field] = value
      else delete account[field]
    }
    if (reading.metered) account.metered = true
    else delete account.metered
    if (reading.version) entry.version = reading.version
    if (reading.refused) account.refusedUntil = Date.now() + REFUSED_MS
    if (!reading.signedIn || other) {
      // Signed out, or someone else signed in: the limits known were another sign-in's.
      account.limits = []
      delete account.readAt
    }
    if (reading.signedIn && reading.limits) {
      account.limits = reading.limits
      account.readAt = Date.now()
      account.refusedUntil = 0
    }
  }

  /**
   * Reads one account from its agent. `poll` keeps to the gaps (and skips an account whose
   * usage service refused lately), `asked` is you pressing Refresh, `must` always reads.
   */
  function read(entry: Entry, account: Account, how: 'poll' | 'asked' | 'must'): Promise<void> {
    if (account.reading) return account.reading
    const now = Date.now()
    const gap = how === 'must' ? 0 : how === 'asked' ? ASKED_MS : GAP_MS
    if (account.signingIn || now - account.askedAt < gap) return Promise.resolve()
    if (how === 'poll' && now < account.refusedUntil) return Promise.resolve()
    account.askedAt = now
    const run = (async () => {
      const tool = await locate(entry.driver.tool)
      entry.installed = Boolean(tool)
      if (!tool) return
      try {
        const reading = await oneAtATime(key(entry, account), () =>
          entry.driver.read(tool, dirOf(entry, account), runDir()),
        )
        // Removed, or a sign-in began, while it was being read: the answer is stale.
        if (!entry.accounts.includes(account) || account.signingIn) return
        take(entry, account, reading)
      } catch {
        account.problem = `${entry.driver.name} didn’t answer`
      }
    })().finally(() => {
      delete account.reading
      settle(entry)
      keep()
      tell()
    })
    account.reading = run
    return run
  }

  function refresh(how: 'poll' | 'asked') {
    for (const entry of entries)
      for (const account of entry.accounts) void read(entry, account, how)
  }

  /** Reads again right after the next reset of a full window: an account may be back. */
  function awaitReset() {
    clearTimeout(atReset)
    if (watchers.size === 0) return
    const now = Date.now()
    const at = nextReset(
      entries.flatMap((entry) => entry.accounts),
      now,
    )
    if (at === undefined) return
    atReset = setTimeout(
      () => {
        const passed = Date.now()
        for (const entry of entries)
          for (const account of entry.accounts)
            if (account.limits.some((limit) => limit.resetsAt && limit.resetsAt <= passed))
              void read(entry, account, 'must')
        tell()
      },
      Math.min(at - now + AFTER_RESET_MS, 2 ** 31 - 1),
    )
  }

  function signIn(entry: Entry, account: Account) {
    if (account.signingIn) return
    let cancelled = false
    account.signingIn = 'starting'
    account.cancel = () => (cancelled = true)
    delete account.problem
    tell()
    void (async () => {
      try {
        const tool = await locate(entry.driver.tool)
        entry.installed = Boolean(tool)
        if (!tool) throw new Error(`${entry.driver.name} isn’t installed`)
        // After whatever is still reading this account: never two processes on one sign-in.
        await oneAtATime(key(entry, account), async () => {
          if (cancelled) throw new Error('Sign-in cancelled')
          const flow = entry.driver.signIn(tool, dirOf(entry, account), runDir(), () => {
            account.signingIn = 'browser'
            tell()
          })
          account.cancel = () => {
            cancelled = true
            flow.cancel()
          }
          await flow.done
        })
        // The agent said it went through; who it is and the limits come with the read.
        account.signedIn = true
        account.limits = []
        delete account.readAt
      } catch (error) {
        if (!cancelled) account.problem = why(error)
      }
      delete account.signingIn
      delete account.cancel
      tell()
      if (entry.accounts.includes(account)) await read(entry, account, 'must')
    })()
  }

  /** The account work goes to once `gone` can't take it: by the rules, said to nobody (you
      did it yourself). */
  function leave(entry: Entry, gone: Account) {
    const others = entry.accounts.filter((account) => account !== gone)
    const next = useFirst(others, Date.now())[0] ?? others[0]
    if (entry.active === gone.id && next) entry.active = next.id
    if (entry.chosen === gone.id && next) entry.chosen = next.id
  }

  async function signOut(entry: Entry, account: Account) {
    account.cancel?.()
    const tool = await locate(entry.driver.tool)
    if (tool)
      await oneAtATime(key(entry, account), () =>
        entry.driver.signOut(tool, dirOf(entry, account), runDir()),
      ).catch(() => {})
  }

  function handle(message: ClientMessage) {
    if (message.type === 'agents.refresh') return refresh(message.now ? 'asked' : 'poll')
    if (!('agent' in message) || !message.type.startsWith('agents.')) return
    const entry = entryOf(message.agent)
    if (!entry) return
    if (message.type === 'agents.add') {
      if (entry.accounts.length >= MOST) return
      const account = fresh({ id: newAccount(entry.driver.id), signedIn: false, limits: [] })
      entry.accounts.push(account)
      keepNow()
      return signIn(entry, account)
    }
    if (!('account' in message)) return
    const account = entry.accounts.find((each) => each.id === message.account)
    if (!account) return
    switch (message.type) {
      case 'agents.signIn':
        signIn(entry, account)
        break
      case 'agents.cancelSignIn':
        account.cancel?.()
        break
      case 'agents.use':
        entry.chosen = entry.active = account.id
        delete entry.moved
        settle(entry)
        keep()
        tell()
        break
      case 'agents.signOut':
        if (account.builtIn) break
        void signOut(entry, account).then(() => {
          // Its address stays, to say which account this was; the rest was the sign-in's.
          account.signedIn = false
          account.limits = []
          delete account.readAt
          delete account.plan
          delete account.org
          delete account.metered
          leave(entry, account)
          keepNow()
          tell()
        })
        break
      case 'agents.remove':
        if (account.builtIn) break
        entry.accounts = entry.accounts.filter((each) => each !== account)
        leave(entry, account)
        settle(entry)
        keepNow()
        tell()
        // Its stored sign-in goes with it (the tool keeps that in the system's keychain),
        // then its folder.
        void signOut(entry, account).then(() => deleteAccount(entry.driver.id, account.id))
        break
    }
  }

  return {
    /** A window starts watching: it hears the state now and on every change. Returns how
        to stop. */
    watch(send: (message: HostMessage) => void): () => void {
      watchers.add(send)
      send(state())
      poll ??= setInterval(() => refresh('poll'), POLL_MS)
      refresh('poll')
      awaitReset()
      return () => {
        watchers.delete(send)
        if (watchers.size > 0) return
        clearInterval(poll)
        clearTimeout(atReset)
        poll = undefined
      }
    },
    handle,

    /* ---------- For the chats (chat/index.ts: Seats) ---------- */

    /** The account an agent's work goes to now, with what's needed to start the agent
        there; or why it can't start (not installed, signed out). An account not read yet
        is read first. */
    async seat(agent: AgentId): Promise<Seat | { problem: string }> {
      const entry = entryOf(agent)
      if (!entry) return { problem: 'Yolren doesn’t know that agent.' }
      const tool = await locate(entry.driver.tool)
      entry.installed = Boolean(tool)
      if (!tool) return { problem: `${entry.driver.name} isn’t installed on this computer.` }
      const inUse = () => entry.accounts.find((account) => account.id === entry.active)
      const first = inUse()
      if (first && first.signedIn === null) await read(entry, first, 'must')
      const account = inUse()
      if (!account) return { problem: `${entry.driver.name} has no account to run on.` }
      if (account.signedIn === false)
        return { problem: `Sign in to ${entry.driver.name} in Settings to start.` }
      const dir = dirOf(entry, account)
      return {
        account: account.id,
        name: account.email ?? account.plan ?? entry.driver.name,
        ...(dir ? { dir } : {}),
        tool,
        key: key(entry, account),
      }
    },
    /** An account ran out under a chat: its limits are read again now, and the rules move
        work to the next account if they say so (settle, as after any reading). */
    async spent(agent: AgentId, id: string): Promise<void> {
      const entry = entryOf(agent)
      const account = entry?.accounts.find((one) => one.id === id)
      if (entry && account) await read(entry, account, 'must')
    },
    /** An account's folder and name, by its id; null once it's gone. */
    account(agent: AgentId, id: string): { dir?: string; name: string } | null {
      const entry = entryOf(agent)
      const account = entry?.accounts.find((one) => one.id === id)
      if (!entry || !account) return null
      const dir = dirOf(entry, account)
      return {
        name: account.email ?? account.plan ?? entry.driver.name,
        ...(dir ? { dir } : {}),
      }
    },
  }
}
