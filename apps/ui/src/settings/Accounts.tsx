/**
 * Settings › Accounts: every sign-in the person has, by agent. An account says what it is called, its
 * address and its plan, how much of its limits is used and when they start over, and which one new chats
 * use; what can be done with it is in the menu at its row's end. What an agent is and can (its version,
 * models, connections) is on its own page, one press on its name away. Agents nobody is signed in to
 * stand under them, a button each.
 */
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Agent, AgentAccount, AgentLimit } from '@yolren/contracts'
import {
  addAccount,
  cancelSignIn,
  chooseAccount,
  logoFor,
  nameOf,
  planName,
  refreshAgents,
  removeAccount,
  shortNameOf,
  signIn,
  signOut,
  useAgents,
  useNow,
  when,
} from '../agents'
import { listenOnline } from '../chat/offline'
import { shortLimit } from '../engine/agents/limit-words'
import { isElapsed, planLimits } from '../engine/agents/limits'
import { renameAccount, useSetup } from '../features/agentset/store'
import { LimitMeter, rowLimits } from '../features/usage/LimitMeter'
import { showLimit, useLimitDisplay, type LimitDisplay } from '../features/usage/limitDisplay'
import { Fold } from '../Fold'
import { host } from '../host'
import { KeyIcon, PencilIcon, PlusIcon, RunningIcon, TrashIcon, YouIcon } from '../icons'
import { DotsIcon } from '../pages/NavIcons'
import { possessive } from '../possessive'
import { PRODUCT_NAME } from '../product'
import { ProviderLogo } from '../ProviderLogo'
import { RESET_IN_AGENT_WORDS, ResetInAgent } from '../ResetInAgent'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { ago } from '../when'
import { Acts } from './Acts'
import { AccountGroups } from './AgentGroups'
import { useEscapeCloses } from './escape'
import { LimitsAgain } from './LimitsAgain'
import { Looking } from './Looking'
import { PageIcon } from './PageIcons'
import { GoSign, Heading, Nothing, PageTop, Sign } from './parts'
import {
  CHECK_FAILED,
  checkFailed,
  isExternalKeyProblem,
  isRawProblem,
  needsSignIn,
  plainProblem,
  whyItFailed,
} from './problem'
import { SigningIn } from './SigningIn'
import '../styles/features/agentset.css'
import '../styles/features/accounts.css'

/** Loaded only while a limit reset's dialog is open: it brings the terminal. */
const SignInScreen = lazy(() => import('./SignInScreen'))
/** The terminal's place while it loads, as high as it will be (its 12 lines). */
const SCREEN_ROOM = <div className="f-agentset-signin" style={{ minHeight: 242 }} />

/** What an account's row says about it. `whole`: never cut (the time a limit lifts is the
    point of the line; the name gives way instead), so it is said short, as the sidebar's
    limit card says it ("Back 6:19 PM"), and in full on hover (`title`). */
export function standingText(
  account: AgentAccount,
  now: number,
  display: LimitDisplay = 'used',
): { text: string; of?: string; title?: string; high?: boolean; whole?: boolean } {
  if (account.signingIn)
    return { text: account.signingIn === 'browser' ? 'Waiting for your browser' : 'Signing in' }
  if (account.problem) return { text: plainProblem(account.problem), high: true }
  if (account.signedIn === null) return { text: 'Checking' }
  if (!account.signedIn) return { text: 'Signed out' }
  if (account.metered) return { text: 'Billed by use' }
  if (account.standing === 'held' || account.standing === 'spent') {
    const back = account.until && account.until > now ? when(account.until, now) : ''
    return {
      text: back ? `Back ${back}` : 'At its limit',
      title: back ? `At its limit, back ${back}` : 'At its limit',
      high: true,
      whole: true,
    }
  }
  const shared = planLimits(account.limits ?? [])
  const current = shared.filter((limit) => !isElapsed(limit, now))
  const limit = current.reduce<AgentLimit | undefined>(
    (most, one) => (!most || one.percent > most.percent ? one : most),
    undefined,
  )
  if (!limit) {
    if (shared.some((one) => isElapsed(one, now))) return { text: 'Limits outdated' }
    return { text: 'Signed in' }
  }
  const { text, high } = showLimit(limit, display)
  return { text, of: shortLimit(limit.label), high }
}

/** An agent's one account that nobody has signed in to yet: there is nothing to show but the way in. */
const isFresh = (agent: Agent) => {
  const [only] = agent.accounts
  return (
    agent.accounts.length === 1 &&
    !only!.email &&
    !only!.label &&
    (needsSignIn(only!) || checkFailed(only!))
  )
}

/** Whether an agent has accounts at all: one of your own, or one that runs on a key, has none. */
const hasAccounts = (agent: Agent) =>
  agent.installed !== false &&
  agent.accounts.length > 0 &&
  (!!agent.login || agent.accounts.some((account) => account.signedIn !== null || account.problem))

/** What an account is called on its own agent's sheet: one that nothing tells apart goes by its agent
    elsewhere, whose name stands right over it here. */
const calledHere = (agent: Agent, account: AgentAccount) => {
  const name = shortNameOf(agent, account)
  return name === agent.name ? 'Your account' : name
}

/** An account's name, changed in place where it stands. Nothing typed takes it back to its address. */
function AccountName({
  agent,
  account,
  editing,
  onEdit,
  onError,
}: {
  agent: Agent
  account: AgentAccount
  editing: boolean
  onEdit: (on: boolean) => void
  onError: (error: string) => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  /** Enter and Escape take the field away, which blurs it: only the first of the two counts. */
  const over = useRef(false)
  /** Shown from the moment it is typed, until the agents say it themselves. */
  const [typed, setTyped] = useState<string | null>(null)
  const [had, setHad] = useState(account.label)
  if (had !== account.label) {
    setHad(account.label)
    setTyped(null)
  }
  const name = calledHere(
    agent,
    typed === null ? account : { ...account, label: typed || undefined },
  )
  if (agent.can?.accounts !== true)
    return (
      <span className="yl-set__label f-acct__name" title={nameOf(agent, account)}>
        {name}
      </span>
    )
  const end = (value: string | null, keys: boolean) => {
    if (over.current) return
    over.current = true
    onEdit(false)
    if (keys) requestAnimationFrame(() => button.current?.focus({ preventScroll: true }))
    if (value === null) return
    const next = value.trim()
    if (next === (account.label ?? '')) return
    onError('')
    setTyped(next)
    void renameAccount(agent.id, account.id, next).then((error) => {
      if (error === undefined) return
      setTyped(null)
      onError(error || 'It couldn’t be renamed.')
    })
  }
  if (editing)
    return (
      <input
        className="f-acct__field"
        aria-label="Account name"
        defaultValue={typed ?? account.label ?? ''}
        placeholder={calledHere(agent, { ...account, label: undefined })}
        maxLength={80}
        spellCheck={false}
        autoComplete="off"
        ref={(input) => {
          if (input && document.activeElement !== input) {
            over.current = false
            input.focus({ preventScroll: true })
            input.select()
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') end(e.currentTarget.value, true)
          else if (e.key === 'Escape') end(null, true)
        }}
        onBlur={(e) => end(e.currentTarget.value, false)}
      />
    )
  return (
    <button
      ref={button}
      type="button"
      className="f-acct__name f-acct__rename"
      aria-label={`Rename ${name}`}
      title={nameOf(agent, account) === name ? undefined : nameOf(agent, account)}
      onClick={() => onEdit(true)}
      onKeyDown={(e) => {
        if (e.key !== 'F2') return
        e.preventDefault()
        onEdit(true)
      }}
    >
      <span>{name}</span>
      <PencilIcon />
    </button>
  )
}

/** One account. `several`: the agent has more, so which one new chats use can be picked here. */
function Account({
  agent,
  account,
  now,
  several,
  onUsage,
}: {
  agent: Agent
  account: AgentAccount
  now: number
  several: boolean
  onUsage: () => void
}) {
  const inUse = agent.active === account.id
  const [removing, setRemoving] = useState(false)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const more = useRef<HTMLButtonElement>(null)
  /** What "Reset in <agent>" asks while it waits for the confirming click, under the row. */
  const [resetAsk, setResetAsk] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState('')
  useEscapeCloses(removing, () => setRemoving(false))
  const display = useLimitDisplay()
  const state = standingText(account, now, display)
  const name = calledHere(agent, account)
  const keyProblem = isExternalKeyProblem(account.problem)
  const signedOut = needsSignIn(account)
  const failed = checkFailed(account)
  const limits = rowLimits(account.limits)
  const shows = limits.length > 0 && !!account.signedIn && !account.problem && !account.signingIn

  // The one thing to do with it now, before its menu. An open limit-reset dialog is ended the way a
  // sign-in is.
  const act = account.resetTerminal
    ? { label: RESET_IN_AGENT_WORDS.close, run: () => cancelSignIn(agent.id, account.id) }
    : account.signingIn
      ? null
      : failed
        ? { label: 'Look again', run: refreshAgents }
        : signedOut
          ? agent.login
            ? // Loud only where work waits for it: on the account new chats use.
              { label: 'Sign in', ink: inUse, run: () => signIn(agent.id, account.id) }
            : { label: 'Look again', run: refreshAgents }
          : null

  const canPick = several && !inUse && !!account.signedIn && !signedOut && !keyProblem
  const canSign = account.signedIn && !account.signingIn && !keyProblem && !!agent.login
  const things: Choice[] = [
    ...(agent.can?.accounts === true
      ? [{ id: 'rename', label: 'Rename', icon: <PencilIcon /> }]
      : []),
    ...(canPick ? [{ id: 'use', label: 'Use for new chats', icon: <YouIcon /> }] : []),
    ...(account.limits.length > limits.length
      ? [{ id: 'limits', label: 'See all limits', icon: <PageIcon of="usage" size={16} /> }]
      : []),
    // Claude Code's and the others' own sign-in is signed out in the tool itself.
    ...(canSign && account.builtIn
      ? [{ id: 'again', label: 'Switch account', icon: <KeyIcon /> }]
      : []),
    ...(account.signedIn && !account.builtIn && !!agent.login
      ? [{ id: 'out', label: 'Sign out', icon: <KeyIcon /> }]
      : []),
    ...(account.builtIn ? [] : [{ id: 'remove', label: 'Remove', icon: <TrashIcon /> }]),
  ]

  const plan = planName(account.plan)
  const address = account.email !== name ? (account.email ?? '') : ''
  const about = [
    // One without a name or an address goes by its plan: that is said once.
    plan !== nameOf(agent, { ...account, label: undefined }) && plan,
    account.org !== account.email && account.org,
  ].filter(Boolean)
  const told = [address, ...about].filter(Boolean).join(' · ')
  // What is wrong takes the line of whose it is: a whole sentence has the room there.
  const trouble =
    account.problem && !account.signingIn
      ? isRawProblem(account.problem)
        ? `${CHECK_FAILED}. ${whyItFailed(agent.name, account.problem)}`
        : account.problem
      : ''

  return (
    <div className="f-acct" data-flip={`${agent.id}/${account.id}`} data-account={account.id}>
      <div className="f-set__row f-acct__row" data-big="" data-bars={shows ? '' : undefined}>
        {several ? (
          <button
            type="button"
            className="f-acct__pick"
            role="radio"
            aria-checked={inUse}
            aria-label={`New chats use ${name}`}
            title={inUse ? 'New chats use this one' : 'Use for new chats'}
            disabled={!inUse && !canPick}
            tabIndex={inUse ? 0 : -1}
            onClick={() => canPick && chooseAccount(agent.id, account.id)}
          >
            <i aria-hidden />
          </button>
        ) : (
          <Sign>{null}</Sign>
        )}
        <span className="yl-set__words">
          <span className="f-acct__named">
            <AccountName
              agent={agent}
              account={account}
              editing={renaming}
              onEdit={setRenaming}
              onError={setRenameError}
            />
            {several && inUse && !renaming && <span className="yl-set__tag">New chats</span>}
          </span>
          {trouble ? (
            <span className="yl-set__about" data-high="" title={account.problem}>
              {trouble}
            </span>
          ) : (
            told && (
              <span className="yl-set__about f-acct__about" title={told}>
                {address && <span>{address}</span>}
                {about.length > 0 && (
                  <span>
                    {address && ' · '}
                    {about.join(' · ')}
                  </span>
                )}
              </span>
            )
          )}
        </span>
        {shows ? (
          <span className="f-acct__limits">
            {limits.map((limit) => (
              <LimitMeter
                key={limit.id}
                name={name}
                account={account}
                limit={limit}
                display={display}
                now={now}
              />
            ))}
          </span>
        ) : (
          !trouble && (
            <span className="f-acct__state" data-high={state.high ? '' : undefined}>
              {account.signingIn && <RunningIcon kind="chase" />}
              <span title={state.title}>{state.text}</span>
            </span>
          )
        )}
        {act && (
          <button className="yl-set__btn" data-ink={act.ink ? '' : undefined} onClick={act.run}>
            {act.label}
          </button>
        )}
        <span className="f-acct__more">
          {things.length > 0 && (
            <>
              <button
                ref={more}
                type="button"
                className="yl-tool"
                aria-label={`More for ${name}`}
                aria-haspopup="dialog"
                aria-expanded={menu !== null}
                onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
              >
                <DotsIcon />
              </button>
              <ChoiceMenu
                open={menu !== null}
                fromKeys={menu?.fromKeys ?? false}
                anchor={more}
                label={`More for ${name}`}
                width={220}
                toEnd
                choices={things}
                value=""
                onPick={(id) => {
                  setMenu(null)
                  if (id === 'rename') setRenaming(true)
                  else if (id === 'use') chooseAccount(agent.id, account.id)
                  else if (id === 'limits') onUsage()
                  else if (id === 'again') signIn(agent.id, account.id)
                  else if (id === 'out') signOut(agent.id, account.id)
                  else setRemoving(true)
                }}
                onClose={(returnFocus, picked) => {
                  setMenu(null)
                  if (returnFocus && !picked) more.current?.focus({ preventScroll: true })
                }}
              />
            </>
          )}
        </span>
      </div>

      <Fold>
        {account.resetInAgent && !account.resetTerminal && (
          <div className="f-acct__note">
            <span>{resetAsk ?? `${agent.name} can reset its limit before that.`}</span>
            <ResetInAgent agent={agent} account={account} onAsk={setResetAsk} />
          </div>
        )}
      </Fold>
      <Fold>{account.signingIn && <SigningIn agent={agent} account={account} />}</Fold>
      <Fold>
        {!account.signingIn && account.resetTerminal && (
          <Suspense fallback={SCREEN_ROOM}>
            <SignInScreen
              agent={agent.id}
              account={account.id}
              terminal={account.resetTerminal}
              label={`${possessive(agent.name)} limit reset`}
              note={RESET_IN_AGENT_WORDS.terminal(possessive(agent.name), PRODUCT_NAME)}
            />
          </Suspense>
        )}
      </Fold>
      <Fold>
        {renameError && (
          <p className="f-acct__note yl-set__note--error" role="alert">
            {renameError}
          </p>
        )}
      </Fold>
      <Fold>
        {removing && (
          <Acts at="asks">
            {/* The server keeps the account's folder and its sign-in unless asked to
                delete them (`accounts.remove` deleteHome), which this never asks. */}
            <span>
              Remove this account from {PRODUCT_NAME}? Its folder and sign-in stay on this computer.
            </span>
            <button className="yl-set__btn" onClick={() => setRemoving(false)}>
              Cancel
            </button>
            <button
              className="yl-set__btn"
              data-ink=""
              onClick={() => removeAccount(agent.id, account.id)}
            >
              Remove
            </button>
          </Acts>
        )}
      </Fold>
    </div>
  )
}

/** An agent and everyone it runs as, and one more. */
function AgentAccounts({
  agent,
  now,
  onAgent,
  onUsage,
}: {
  agent: Agent
  now: number
  onAgent: () => void
  onUsage: () => void
}) {
  const several = agent.accounts.length > 1
  const rows = agent.accounts.map((account) => (
    <Account
      key={account.id}
      agent={agent}
      account={account}
      now={now}
      several={several}
      onUsage={onUsage}
    />
  ))
  return (
    <div className="yl-set__sheet f-accts" data-agent={agent.id} data-flip={agent.id}>
      <button
        type="button"
        className="f-set__go f-accts__agent"
        aria-label={`${agent.name}: models, connections and skills`}
        onClick={onAgent}
      >
        <Sign>
          <ProviderLogo src={logoFor(agent)} />
        </Sign>
        <span className="yl-set__words">
          <span className="yl-set__label">{agent.name}</span>
        </span>
        <span className="f-set__go-end">Models and more</span>
        <GoSign />
      </button>
      {several ? (
        <div
          className="f-accts__list"
          role="radiogroup"
          aria-label={`New chats with ${agent.name} use`}
          onKeyDown={(e) => {
            const at = (e.target as HTMLElement).closest('[role="radio"]')
            const step = /^Arrow(Down|Right)$/.test(e.key)
              ? 1
              : /^Arrow(Up|Left)$/.test(e.key)
                ? -1
                : 0
            if (!at || !step) return
            e.preventDefault()
            const all = [
              ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="radio"]:not(:disabled)',
              ),
            ]
            const next =
              all[(all.indexOf(at as HTMLButtonElement) + step + all.length) % all.length]
            next?.focus()
            next?.click()
          }}
        >
          {rows}
        </div>
      ) : (
        rows
      )}
      {agent.can?.accounts !== false && (
        <button
          className="yl-set__add"
          data-big=""
          aria-label={`Add account to ${agent.name}`}
          onClick={() => addAccount(agent.id)}
        >
          <span className="yl-set__icon yl-set__plus">
            <PlusIcon />
          </span>
          Add another account
          {!several && <span className="yl-set__end">To go on when one is at its limit</span>}
        </button>
      )}
      <Fold>
        {agent.addProblem && (
          <p
            className="f-acct__note yl-set__note--error"
            role="alert"
            title={isRawProblem(agent.addProblem) ? agent.addProblem : undefined}
          >
            {isRawProblem(agent.addProblem)
              ? 'The account could not be added. Try again.'
              : agent.addProblem}
          </p>
        )}
      </Fold>
    </div>
  )
}

/** How one gets in, said before the press. */
const wayIn = (agent: Agent) =>
  !agent.login
    ? 'Sign in with its own app or in a terminal, then look again'
    : agent.login === 'browser' || agent.loginOpensPage
      ? 'Opens your browser'
      : 'Asks here or in your browser'

/** An agent that is here and that nobody is signed in to. */
function SignInRow({ agent }: { agent: Agent }) {
  const account = agent.accounts[0]!
  const { problem } = account
  const failed = checkFailed(account)
  const looks = failed || !agent.login
  return (
    <div className="f-acct" data-agent={agent.id} data-flip={agent.id}>
      <div className="f-set__row f-acct__row" data-big="">
        <Sign>
          <ProviderLogo src={logoFor(agent)} />
        </Sign>
        <span className="yl-set__words">
          <span className="yl-set__label">{agent.name}</span>
          <span
            className="yl-set__about"
            data-high={problem ? '' : undefined}
            title={problem || undefined}
          >
            {failed
              ? `${CHECK_FAILED}. ${whyItFailed(agent.name, problem!)}`
              : problem
                ? plainProblem(problem)
                : wayIn(agent)}
          </span>
        </span>
        {!account.signingIn && (
          <>
            {looks && (
              <button className="yl-set__btn" onClick={refreshAgents}>
                Look again
              </button>
            )}
            {agent.login && (
              <button
                className="yl-set__btn"
                aria-label={`Sign in to ${agent.name}`}
                onClick={() => signIn(agent.id, account.id)}
              >
                Sign in
              </button>
            )}
          </>
        )}
      </div>
      <Fold>{account.signingIn && <SigningIn agent={agent} account={account} />}</Fold>
    </div>
  )
}

/** When the limits were read, while they can't be read again. */
function Offline({ agents, now }: { agents: readonly Agent[]; now: number }) {
  const offline = useSyncExternalStore(
    listenOnline,
    () => navigator.onLine === false,
    () => false,
  )
  const read = Math.max(
    0,
    ...agents.flatMap((agent) => agent.accounts.map((account) => account.readAt ?? 0)),
  )
  return (
    <Fold>
      {offline && (
        <p className="yl-set__hint" role="status">
          No internet connection.{read > 0 && ` The limits were read ${ago(read, now)}.`}
        </p>
      )}
    </Fold>
  )
}

export function AccountsPage({
  at,
  onAgent,
  onAgents,
  onUsage,
}: {
  /** The agent whose accounts were asked for. */
  at?: string | null
  /** Opens an agent's own page. */
  onAgent: (agent: string) => void
  /** Opens the list of agents. */
  onAgents: () => void
  onUsage: () => void
}) {
  const { known, agents } = useAgents()
  const own = useSetup().own
  const now = useNow()
  const page = useRef<HTMLDivElement>(null)
  const here = agents.filter(
    (agent) => hasAccounts(agent) && !own?.some((one) => one.id === agent.id),
  )
  const signedIn = here.filter((agent) => !isFresh(agent))
  const fresh = here.filter(isFresh)
  const ready = known && here.length > 0
  useEffect(() => {
    if (!ready || !at) return
    page.current
      ?.querySelector(`[data-agent="${CSS.escape(at)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [ready, at])
  return (
    <div ref={page} className="f-accounts">
      <PageTop title="Accounts">{here.length > 0 && <LimitsAgain />}</PageTop>
      {host.demo && (
        <p className="yl-set__hint">These are examples. In the desktop app you connect your own.</p>
      )}
      <Offline agents={here} now={now} />
      {!known && <Looking />}
      {known && here.length === 0 && (
        <div className="yl-set__sheet">
          <Nothing of="accounts" title="No agent to sign in to yet" about="Set one up first.">
            <button className="yl-set__btn" onClick={onAgents}>
              Go to Agents
            </button>
          </Nothing>
        </div>
      )}
      {signedIn.map((agent) => (
        <AgentAccounts
          key={agent.id}
          agent={agent}
          now={now}
          onAgent={() => onAgent(agent.id)}
          onUsage={onUsage}
        />
      ))}
      {fresh.length > 0 && (
        <>
          <Heading title={signedIn.length > 0 ? 'Not signed in' : 'Sign in to begin'} />
          <div className="yl-set__sheet">
            {fresh.map((agent) => (
              <SignInRow key={agent.id} agent={agent} />
            ))}
          </div>
        </>
      )}
      <AccountGroups />
    </div>
  )
}
