/**
 * The window's `agents.*` messages, answered from TasteCode's server (spec 3.5): the roster
 * of every source with its accounts, sign-ins, limits, models, efforts and permission modes,
 * sent as `agents.state` whenever any of it changes. Sign-in runs the provider's own flow:
 * an in-app OAuth page (`auth.startLogin`) or its CLI in a server-side terminal
 * (`providers.launch`, dev's provider-install.ts), whose first sign-in link is opened unless
 * that CLI opens its page itself.
 */
import { RESET_REREAD, resetRereadDue, type ResetReread, type ResetWatch } from './reset-reread'
import type { Agent, SignInTerminal } from '@yolren/contracts'
import type { AgentsClientMessage, Connection, Emit, RosterStore, Source } from '../core/types'
import type { ProviderId } from '../core/dev'
import {
  beginLimitReset,
  beginLogin,
  cancelInstall,
  clearInstall,
  installState,
  limitResetKey,
  loginKey,
  resizeSession,
  signInCode,
  subscribeInstalls,
  typeInto,
} from '../core/dev-agents'
import {
  DEFAULT_ACCOUNT,
  type ProviderAccount,
  type Roster,
  type SourceDetail,
} from '../core/roster'
import { parseSourceId, sourceId } from '../core/sources'
import { rosterComplete } from './complete'
import { resetsOf, rowsOf, windowFull, type LimitSource } from './limits'
import { freeAccountLabel } from './words'
import {
  accountKey,
  agentsOf,
  limitKey,
  type AuthRead,
  type Problem,
  type SigningIn,
} from './state'
import { signInFailureLine } from './sign-in-line'

/** Focus fires often: a refresh without `now` skips what was read this recently. */
const QUIET_MS = 60_000
/** The designer's words when a reset was asked for and none was spent. */
export const NOTHING_TO_RESET = 'No limit was full, so no reset was spent'
export const NO_RESETS_LEFT = 'No resets left on this account'
/** The longest the first full roster is waited for: a sign-in or a list of models that never
    answers can't keep the chat box from sending for good. */
const COMPLETE_WITHIN_MS = 20_000
/** How much of a sign-in terminal's latest output each state carries: a full screen of a
    tool that redraws, with room to spare. */
const TERMINAL_CHARS = 32_000

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Opens a sign-in page in your browser (the desktop shell sends a window.open there). */
const openUrl = (url: string) => {
  if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
}

/** A roster without the agents half's extras (A's stub) still serves the basics. */
function extrasOf(
  roster: RosterStore,
): Pick<Roster, 'detail' | 'accounts' | 'refresh' | 'refreshAccounts' | 'refreshModels'> {
  const full = roster as Partial<Roster>
  return {
    detail:
      full.detail?.bind(full) ??
      ((id) =>
        roster.source(id) ? ({ kind: 'provider', mark: 'custom' } as SourceDetail) : undefined),
    accounts: full.accounts?.bind(full) ?? (() => [] as ProviderAccount[]),
    refresh: full.refresh?.bind(full) ?? (() => Promise.resolve()),
    refreshAccounts: full.refreshAccounts?.bind(full) ?? (() => Promise.resolve()),
    refreshModels: full.refreshModels?.bind(full) ?? (() => Promise.resolve()),
  }
}

/** How often a CLI sign-in under way has its account's sign-in read (watchCliSignIn). */
const CLI_SIGN_IN_CHECK_MS = 6_000

export function createAgentsService(deps: {
  connection: Connection
  roster: RosterStore
  emit: Emit
  /** For tests: how long the first full roster is waited for. */
  completeWithinMs?: number
  /** For tests: when an open limit-reset dialog's account has its limits read again. */
  resetReread?: Partial<ResetReread>
  /** For tests: how often a CLI sign-in under way has its account's sign-in read. */
  cliSignInCheckMs?: number
}): {
  handle(message: AgentsClientMessage): void
  /** Reads one account's sign-in now, past the quiet time: a turn of it just failed. */
  check(source: string, account: string | undefined): void
} {
  const { connection, roster, emit } = deps
  const extra = extrasOf(roster)
  const auth = new Map<string, AuthRead>()
  const signing = new Map<string, SigningIn>()
  const problems = new Map<string, Problem>()
  /** The providers with a new account on its way, and why the last one could not be added. */
  const adding = new Set<ProviderId>()
  const addProblems = new Map<ProviderId, string>()
  const limits = new Map<string, { source: LimitSource; readAt: number }>()
  /** The accounts spending a limit reset now, by `accountKey`: one at a time each. */
  const resetting = new Set<string>()
  /** Signed in a moment ago, and not read again yet. */
  const arriving = new Set<string>()
  /** The accounts whose agent is open at its own limit-reset dialog, by `accountKey`. */
  const resetOpen = new Set<string>()
  /** When each open limit-reset dialog's account last had its limits read, by `accountKey`. */
  const resetReadAt = new Map<string, ResetWatch & { outputEnd: number }>()
  /** When each account's sign-in was last asked, by `accountKey`. */
  const asked = new Map<string, number>()
  const limitsAsked = new Map<string, number>()
  let watching = false
  let queued = false
  // The first full roster (complete.ts): once in, it stays in.
  let complete = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  const isComplete = () => {
    if (complete) return true
    complete = rosterComplete({
      known: roster.known,
      sources: roster.sources(),
      checkable,
      accountIds,
      auth,
    })
    if (complete && deadline !== undefined) clearTimeout(deadline)
    else if (!complete && deadline === undefined)
      deadline = setTimeout(() => {
        complete = true
        say()
      }, deps.completeWithinMs ?? COMPLETE_WITHIN_MS)
    return complete
  }

  const say = () => {
    if (!watching || !roster.known || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      const whole = isComplete()
      const offered = (roster as Partial<Roster>).offered?.()
      const now = Date.now()
      const agents = agentsOf({
        sources: roster.sources(),
        detail: extra.detail,
        accounts: extra.accounts,
        activeAccount: (provider) => roster.activeAccount(provider),
        auth,
        signing,
        arriving,
        terminals: terminals(),
        problems,
        addProblems,
        limits,
        resetting,
        resetTerminals: resetTerminals(),
        now,
      })
      emit({
        type: 'agents.state',
        complete: whole,
        ...(offered ? { offered: [...offered] } : {}),
        agents,
      })
      sayAtNextReset(agents, now)
    })
  }

  // A window's reset passing changes what the window shows (its share starts over, an account
  // at its limit is back) with nothing new from the server: the state is said again then.
  let resetTimer: ReturnType<typeof setTimeout> | undefined
  const sayAtNextReset = (agents: readonly Agent[], now: number) => {
    if (resetTimer !== undefined) clearTimeout(resetTimer)
    resetTimer = undefined
    let next = Infinity
    for (const agent of agents)
      for (const account of agent.accounts)
        for (const limit of account.limits)
          if (limit.resetsAt !== undefined && limit.resetsAt > now)
            next = Math.min(next, limit.resetsAt)
    if (next === Infinity) return
    // Timers longer than about 24.8 days overflow; a later state sets it again anyway.
    resetTimer = setTimeout(say, Math.min(next - now + 250, 2 ** 31 - 1))
  }

  /** The ids of a source's accounts, the default first. */
  const accountIds = (source: Source) => {
    const detail = extra.detail(source.id)
    if (detail?.kind !== 'provider' || source.capabilities?.multipleAccounts !== true)
      return [DEFAULT_ACCOUNT]
    const listed = extra.accounts(source.ref.provider).map((account) => account.id)
    return listed.length ? listed : [DEFAULT_ACCOUNT]
  }

  const target = (source: Source, account: string) => ({
    provider: source.ref.provider,
    ...(source.ref.agent ? { agent: source.ref.agent } : {}),
    ...(account !== DEFAULT_ACCOUNT ? { accountId: account } : {}),
  })

  /** Whether the server can tell this source's sign-in (`auth.status` asks its CLI). */
  const checkable = (source: Source) => {
    // A custom harness owns its sign-in. The built-in tool cannot report it.
    const kind = extra.detail(source.id)?.kind
    return source.installed === true && kind !== 'connection' && kind !== 'harness'
  }

  const fail = (key: string, text: string, signIn = false) =>
    problems.set(key, { text, at: Date.now(), ...(signIn ? { signIn } : {}) })

  /**
   * An account that reads signed in has no failed sign-in to tell of any more, and nothing else
   * that went wrong a while ago hides its plan and limits for good. What was just said stays:
   * most actions are followed by a read.
   */
  function settleProblem(key: string, readAt: number) {
    const held = problems.get(key)
    if (held && (held.signIn || readAt - held.at >= QUIET_MS)) problems.delete(key)
  }

  async function readAuth(
    source: Source,
    account: string,
    intent: 'background' | 'refresh' = 'background',
  ) {
    const key = accountKey(source.id, account)
    const readAt = Date.now()
    asked.set(key, readAt)
    try {
      const result = await connection.request('auth.status', target(source, account))
      if (result.signedIn) {
        settleProblem(key, readAt)
        followSignIn(source, account, auth.get(key), result)
      }
      auth.set(key, {
        signedIn: result.signedIn,
        ...(result.email ? { email: result.email } : {}),
        ...(result.plan ? { plan: result.plan } : {}),
      })
      if (result.signedIn) void readLimits(source, account, intent)
    } catch (error) {
      auth.set(key, { problem: message(error) })
    }
    arriving.delete(key)
    say()
  }

  /**
   * A sign-in can bring models: an agent that lists none while signed out is asked again, and
   * so is one signed in as someone else or on another plan. Read from the sign-in itself, so it
   * holds for one finished in the app, in the agent's own CLI or in a terminal of the person's.
   */
  function followSignIn(
    source: Source,
    account: string,
    before: AuthRead | undefined,
    now: { email?: string | undefined; plan?: string | undefined },
  ) {
    if (account !== (roster.activeAccount(source.ref.provider) ?? DEFAULT_ACCOUNT)) return
    const changed = (was: string | undefined, is: string | undefined) =>
      was !== undefined && is !== undefined && was !== is
    const other =
      before !== undefined &&
      'signedIn' in before &&
      (!before.signedIn || changed(before.email, now.email) || changed(before.plan, now.plan))
    if (other || roster.source(source.id)?.modelsState === 'failed')
      void extra.refreshModels(source.id)
  }

  /** Limits belong to a provider's accounts, not to the agents reached through it. */
  async function readLimits(
    source: Source,
    account: string,
    intent: 'background' | 'visible' | 'refresh',
  ) {
    if (extra.detail(source.id)?.kind !== 'provider') return
    const provider = source.ref.provider
    const key = limitKey(provider, account)
    if (intent === 'background' && Date.now() - (limitsAsked.get(key) ?? 0) < QUIET_MS) return
    limitsAsked.set(key, Date.now())
    try {
      const summary = await connection.request('usage.summary', {
        provider,
        ...(account !== DEFAULT_ACCOUNT ? { accountId: account } : {}),
        intent,
      })
      const source: LimitSource =
        summary.limitSource ??
        (summary.limits.length
          ? { provider, status: 'ready', limits: summary.limits }
          : { provider, status: 'unavailable' })
      limits.set(key, { source, readAt: Date.now() })
      say()
    } catch {
      // Not read: the account keeps what it showed.
    }
  }

  /** Reads every account's sign-in; `all` also those read within the quiet time. */
  function readAll(all: boolean, intent: 'background' | 'refresh') {
    const now = Date.now()
    for (const source of roster.sources()) {
      if (!checkable(source)) continue
      for (const account of accountIds(source)) {
        const key = accountKey(source.id, account)
        if (all || now - (asked.get(key) ?? 0) >= QUIET_MS) void readAuth(source, account, intent)
        else if (intent === 'refresh') void readLimits(source, account, intent)
      }
    }
  }

  /** The source and account a message names, if they exist. */
  function find(agent: string, account?: string) {
    const ref = parseSourceId(agent)
    const source = ref ? roster.source(sourceId(ref)) : undefined
    if (!source) return undefined
    const id = account ?? DEFAULT_ACCOUNT
    if (account !== undefined && !accountIds(source).includes(id)) return undefined
    return { source, account: id, key: accountKey(source.id, id) }
  }

  async function signIn(source: Source, account: string) {
    const key = accountKey(source.id, account)
    const setup = extra.detail(source.id)?.setup
    if (!setup || signing.has(key)) return
    problems.delete(key)
    if (setup.login === 'app') {
      const attempt: SigningIn = { phase: 'starting' }
      signing.set(key, attempt)
      say()
      try {
        const { loginId, authUrl } = await connection.request(
          'auth.startLogin',
          target(source, account),
        )
        if (attempt.cancelled) {
          // Cancelled while the server waited for the page: the login it made is ended there.
          await connection
            .request('auth.cancelLogin', { ...target(source, account), loginId })
            .catch(() => undefined)
          return
        }
        if (attempt.ended?.includes(loginId)) signing.delete(key)
        else {
          signing.set(key, { phase: authUrl ? 'browser' : 'starting', loginId })
          if (authUrl) openUrl(authUrl)
        }
      } catch (error) {
        // Of no interest once given up; the row may be another attempt's by now.
        if (attempt.cancelled) return
        signing.delete(key)
        fail(key, message(error))
      }
      say()
      return
    }
    // The provider's CLI signs in, in a terminal on the server; its first link is opened. One
    // that opens its page itself has the link only kept, or one press made two browser tabs.
    const before = auth.get(key)
    signing.set(key, { phase: 'starting', cli: true })
    say()
    try {
      await beginLogin(
        connection.transport,
        target(source, account),
        setup.loginOpensBrowser === true ? () => undefined : openUrl,
      )
    } catch (error) {
      signing.delete(key)
      fail(key, message(error))
    }
    watchCli()
    say()
    if (signing.get(key)?.cli)
      watchCliSignIn(
        source,
        account,
        before !== undefined && 'signedIn' in before && before.signedIn,
      )
  }

  /**
   * A CLI sign-in is read while it runs, and once the account reads signed in its terminal is
   * ended: some tools stay open after signing in (agy goes on into its own session), and the
   * row then said "Signing in" until the person pressed Cancel. One read at a time.
   * An account that was signed in as it began ("Sign in again") reads so all along, which says
   * nothing of the new sign-in: ended after the first read, nobody could finish one. Its
   * terminal goes on until its tool ends, or the account has read signed out in between.
   */
  function watchCliSignIn(source: Source, account: string, wasSignedIn: boolean) {
    const key = accountKey(source.id, account)
    let already = wasSignedIn
    let reading = false
    const timer = setInterval(() => {
      const state = signing.get(key)
      if (!state?.cli) {
        clearInterval(timer)
        return
      }
      if (reading) return
      reading = true
      void readAuth(source, account)
        .then(() => {
          const read = auth.get(key)
          if (!signing.get(key)?.cli || !read || !('signedIn' in read)) return
          if (!read.signedIn) already = false
          else if (!already) {
            clearInterval(timer)
            return cancel(source, account)
          }
        })
        .finally(() => {
          reading = false
        })
    }, deps.cliSignInCheckMs ?? CLI_SIGN_IN_CHECK_MS)
  }

  /** A CLI sign-in's place in the install store, from its `accountKey`. */
  function loginOf(key: string) {
    const at = key.lastIndexOf('@')
    const account = key.slice(at + 1)
    const source = roster.source(key.slice(0, at))
    if (!source) return undefined
    return { source, account, login: loginKey(target(source, account)) }
  }

  /** What each CLI sign-in under way shows: its terminal's latest output, and the code and
      page it gave. Every CLI's, through one terminal, whatever it prints. */
  function terminals() {
    const shown = new Map<string, SignInTerminal>()
    for (const [key, state] of signing) {
      if (!state.cli) continue
      const run = installState(loginOf(key)?.login ?? '')
      if (run?.phase !== 'running') continue
      const output = run.log.slice(-TERMINAL_CHARS)
      const code = signInCode(run.log, run.openedAuthUrl)
      shown.set(key, {
        output,
        offset: run.logOffset + run.log.length - output.length,
        ...(code ? { code } : {}),
        ...(run.openedAuthUrl ? { url: run.openedAuthUrl } : {}),
      })
    }
    return shown
  }

  /** CLI sign-ins: the browser opened, or the CLI ended (then its sign-in is read again). */
  function watchCli() {
    for (const [key, state] of signing) {
      if (!state.cli) continue
      const found = loginOf(key)
      if (!found) continue
      const { source, account, login } = found
      const run = installState(login)
      if (!run) continue
      if (run.phase === 'running') {
        if (run.openedAuthUrl && state.phase !== 'browser')
          signing.set(key, { ...state, phase: 'browser' })
        continue
      }
      signing.delete(key)
      // Never a tool's raw JSON on the row: that one reads as signed out (sign-in-line.ts).
      const said = run.phase === 'failed' ? signInFailureLine(run.lastLine) : undefined
      if (said) fail(key, said, true)
      clearInstall(login)
      if (run.phase !== 'failed') arriving.add(key)
      void readAuth(source, account)
    }
    // A limit-reset dialog that ended: the person may have spent a reset there.
    for (const key of resetOpen) {
      const found = loginOf(key)
      if (!found) continue
      const reset = resetKeyOf(found.source, found.account)
      const run = installState(reset)
      if (!run) continue
      if (run.phase === 'running') {
        // Claude Code stays open after its dialog (a whole session; it ends only when the
        // person quits it), so what it just printed may be a reset spent: read the account's
        // limits again while it runs, backing off (reset-reread.ts).
        const now = Date.now()
        const end = run.logOffset + run.log.length
        const seen = resetReadAt.get(key)
        const watch = seen
          ? end === seen.outputEnd
            ? seen
            : { ...seen, outputAt: now, outputEnd: end }
          : { openedAt: now, readAt: now, outputAt: now, outputEnd: end }
        if (seen && resetRereadDue(watch, now, { ...RESET_REREAD, ...deps.resetReread })) {
          watch.readAt = now
          void readLimits(found.source, found.account, 'refresh')
        }
        resetReadAt.set(key, watch)
        continue
      }
      resetOpen.delete(key)
      resetReadAt.delete(key)
      clearInstall(reset)
      void readLimits(found.source, found.account, 'refresh')
    }
    say()
  }

  async function cancel(source: Source, account: string) {
    const key = accountKey(source.id, account)
    const state = signing.get(key)
    if (!state) {
      // Its open limit-reset dialog instead: Claude Code stays open after it until it is quit,
      // so the same Cancel ends that terminal (its whole process tree, as the server closes
      // any terminal). Its end is read as for any other end: the dialog goes, the account may
      // open another, and its limits are read once more (watchCli).
      if (!resetOpen.has(key)) return
      const reset = resetKeyOf(source, account)
      await cancelInstall(connection.transport, reset).catch(() => {})
      if (installState(reset)?.phase === 'running' || !resetOpen.delete(key)) return
      resetReadAt.delete(key)
      clearInstall(reset)
      void readLimits(source, account, 'refresh')
      say()
      return
    }
    state.cancelled = true
    signing.delete(key)
    say()
    try {
      if (state.cli) await cancelInstall(connection.transport, loginKey(target(source, account)))
      else if (state.loginId)
        await connection.request('auth.cancelLogin', {
          ...target(source, account),
          loginId: state.loginId,
        })
    } catch {
      // Already over: its end is read below.
    }
    void readAuth(source, account)
  }

  async function act(key: string, run: () => Promise<unknown>, after: () => Promise<unknown>) {
    problems.delete(key)
    try {
      await run()
    } catch (error) {
      fail(key, message(error))
    }
    await after().catch(() => undefined)
    say()
  }

  /**
   * Spends ONE of an account's limit resets (the designer's `spendReset`): only when the window
   * asks (the person's confirmed click), never while one is being spent for that account, and
   * only when its readings say it has one. Each ask carries its own idempotency key, so a
   * retry of the same request is never a second reset.
   */
  async function spendReset(source: Source, account: string, key: string) {
    if (extra.detail(source.id)?.kind !== 'provider' || resetting.has(key)) return
    const provider = source.ref.provider
    if (!resetsOf(rowsOf(limits.get(limitKey(provider, account))?.source))) return
    resetting.add(key)
    problems.delete(key)
    say()
    let said = ''
    try {
      const { outcome } = await connection.request('usage.consumeReset', {
        provider,
        ...(account !== DEFAULT_ACCOUNT ? { accountId: account } : {}),
        idempotencyKey: crypto.randomUUID(),
      })
      if (outcome === 'nothingToReset') said = NOTHING_TO_RESET
      else if (outcome === 'noCredit') said = NO_RESETS_LEFT
    } catch (error) {
      said = message(error)
    }
    resetting.delete(key)
    await readLimits(source, account, 'refresh')
    if (said) fail(key, said)
    say()
  }

  /** Where an account's limit-reset dialog runs in the install store. */
  const resetKeyOf = (source: Source, account: string) =>
    limitResetKey({
      provider: source.ref.provider,
      ...(account !== DEFAULT_ACCOUNT ? { accountId: account } : {}),
    })

  /**
   * Opens the account's own agent at its limit-reset dialog (`Capabilities.limitResetCommand`)
   * in a terminal on the server, the way a CLI sign-in runs, for the person to read and confirm
   * there. Only when the window asks (the person's click), only where the agent declares such a
   * dialog, only while a window of the account is full, and one at a time per account. Nothing
   * is typed into it and no link it prints is opened; its limits are read again when it ends.
   */
  async function openReset(source: Source, account: string, key: string) {
    if (extra.detail(source.id)?.kind !== 'provider' || resetOpen.has(key)) return
    if (!source.capabilities?.limitResetCommand) return
    const provider = source.ref.provider
    if (!windowFull(rowsOf(limits.get(limitKey(provider, account))?.source), Date.now())) return
    resetOpen.add(key)
    problems.delete(key)
    say()
    try {
      await beginLimitReset(connection.transport, {
        provider,
        ...(account !== DEFAULT_ACCOUNT ? { accountId: account } : {}),
      })
    } catch (error) {
      resetOpen.delete(key)
      clearInstall(resetKeyOf(source, account))
      fail(key, message(error))
    }
    watchCli()
    say()
  }

  /** What each open limit-reset dialog shows: its terminal's latest output. */
  function resetTerminals() {
    const shown = new Map<string, SignInTerminal>()
    for (const key of resetOpen) {
      const found = loginOf(key)
      const run = found ? installState(resetKeyOf(found.source, found.account)) : undefined
      if (run?.phase !== 'running') continue
      const output = run.log.slice(-TERMINAL_CHARS)
      shown.set(key, { output, offset: run.logOffset + run.log.length - output.length })
    }
    return shown
  }

  function handle(incoming: AgentsClientMessage) {
    switch (incoming.type) {
      case 'agents.watch':
        watching = true
        if (roster.known) readAll(false, 'background')
        say()
        return
      case 'agents.refresh':
        if (incoming.now) {
          // Asked for by hand: what an earlier action said is read, so the rows start afresh.
          for (const [key, problem] of problems) if (!problem.signIn) problems.delete(key)
          addProblems.clear()
          void extra.refresh().then(() => readAll(true, 'refresh'))
        } else readAll(false, 'background')
        return
      case 'agents.readLimits': {
        const found = find(incoming.agent, incoming.account)
        if (found) void readLimits(found.source, found.account, 'visible')
        return
      }
      case 'agents.add': {
        const found = find(incoming.agent)
        if (!found || extra.detail(found.source.id)?.kind !== 'provider') return
        if (found.source.capabilities?.multipleAccounts !== true) return
        const provider: ProviderId = found.source.ref.provider
        // A second press while the first is on its way would ask for the same label, or add
        // an account nobody wanted.
        if (adding.has(provider)) return
        adding.add(provider)
        if (addProblems.delete(provider)) say()
        const taken = extra.accounts(provider).map((account) => account.label)
        void connection
          .request('accounts.create', {
            provider,
            label: freeAccountLabel(taken),
            home: { kind: 'managed' },
          })
          .then(async ({ account }) => {
            await extra.refreshAccounts()
            adding.delete(provider)
            say()
            await signIn(found.source, account.id)
          })
          .catch((error: unknown) => {
            // Of no account: said where accounts are added.
            adding.delete(provider)
            addProblems.set(provider, message(error))
            say()
          })
        return
      }
      case 'agents.remove': {
        const found = find(incoming.agent, incoming.account)
        if (!found || found.account === DEFAULT_ACCOUNT) return
        void act(
          found.key,
          () =>
            connection.request('accounts.remove', {
              provider: found.source.ref.provider,
              accountId: found.account,
            }),
          extra.refreshAccounts,
        )
        return
      }
      case 'agents.use': {
        const found = find(incoming.agent, incoming.account)
        if (!found || extra.detail(found.source.id)?.kind !== 'provider') return
        void act(
          found.key,
          () =>
            connection.request('accounts.setActive', {
              provider: found.source.ref.provider,
              accountId: found.account,
            }),
          extra.refreshAccounts,
        )
        return
      }
      case 'agents.signIn': {
        const found = find(incoming.agent, incoming.account)
        if (found) void signIn(found.source, found.account)
        return
      }
      case 'agents.cancelSignIn': {
        const found = find(incoming.agent, incoming.account)
        if (found) void cancel(found.source, found.account)
        return
      }
      case 'agents.signInInput':
      case 'agents.signInResize': {
        const found = find(incoming.agent, incoming.account)
        if (!found) return
        // The person's own keys, into the sign-in or the limit-reset dialog that runs.
        const login = signing.get(found.key)?.cli
          ? loginKey(target(found.source, found.account))
          : resetOpen.has(found.key)
            ? resetKeyOf(found.source, found.account)
            : undefined
        if (!login) return
        const sent =
          incoming.type === 'agents.signInInput'
            ? typeInto(connection.transport, login, incoming.data)
            : resizeSession(connection.transport, login, incoming.cols, incoming.rows)
        // A terminal that just ended takes no keys; its end is read as it comes.
        void sent.catch(() => undefined)
        return
      }
      case 'agents.reset': {
        const found = find(incoming.agent, incoming.account)
        if (found) void spendReset(found.source, found.account, found.key)
        return
      }
      case 'agents.openReset': {
        const found = find(incoming.agent, incoming.account)
        if (found) void openReset(found.source, found.account, found.key)
        return
      }
      case 'agents.signOut': {
        const found = find(incoming.agent, incoming.account)
        if (!found || extra.detail(found.source.id)?.signOut === false) return
        void act(
          found.key,
          () => connection.request('auth.signOut', target(found.source, found.account)),
          () => readAuth(found.source, found.account),
        )
        return
      }
    }
  }

  // The roster changed (a source came or went, models arrived, accounts changed): new
  // accounts are asked about, and the window hears it.
  let wasKnown = roster.known
  roster.subscribe(() => {
    if (watching) {
      if (!wasKnown) readAll(false, 'background')
      else
        for (const source of roster.sources())
          if (checkable(source))
            for (const account of accountIds(source))
              if (!asked.has(accountKey(source.id, account))) void readAuth(source, account)
    }
    wasKnown = roster.known
    say()
  })

  connection.on('auth.event', (event) => {
    const id = sourceId({
      provider: event.provider,
      ...(event.agent ? { agent: event.agent } : {}),
    })
    const source = roster.source(id)
    if (!source) return
    const account = event.accountId ?? DEFAULT_ACCOUNT
    const key = accountKey(source.id, account)
    // Only its own end takes a sign-in off the row: an event without an id is a change noticed
    // elsewhere, and one with another id is of an attempt already given up.
    const state = signing.get(key)
    if (state && event.loginId !== null) {
      if (state.loginId === event.loginId) signing.delete(key)
      else if (state.loginId === undefined) (state.ended ??= []).push(event.loginId)
    }
    if (!event.success && event.error && (!state?.loginId || !signing.has(key)))
      fail(key, event.error, true)
    if (event.success) arriving.add(key)
    void readAuth(source, account)
    void readLimits(source, account, 'refresh')
  })
  connection.on('usage.limits', ({ source }) => {
    limits.set(limitKey(source.provider, source.accountId ?? DEFAULT_ACCOUNT), {
      source,
      readAt: source.status === 'ready' ? (source.checkedAt ?? Date.now()) : Date.now(),
    })
    say()
  })
  connection.on('usage.changed', ({ provider, accountId }) => {
    const source = roster.source(sourceId({ provider }))
    if (source) void readLimits(source, accountId ?? DEFAULT_ACCOUNT, 'background')
  })
  connection.on('agentSettings.changed', () => {
    if (watching) void extra.refresh().then(() => readAll(true, 'background'))
  })
  connection.onResync(() => {
    asked.clear()
    if (watching) readAll(true, 'background')
  })
  subscribeInstalls(watchCli)

  function check(agent: string, account: string | undefined) {
    const found = find(agent, account)
    if (!found || !checkable(found.source)) return
    void readAuth(found.source, found.account)
  }

  return { handle, check }
}
