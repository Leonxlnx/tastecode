/**
 * Settings › Agents, one agent's accounts. Signed out, the page is the way in: one button, then what
 * to do in the browser. Signed in, an account says who it is and what is left of its plan; what can
 * be done with it is in the menu at its row's end. With several, each has a box of its own that opens.
 */
import { lazy, Suspense, useRef, useState } from 'react'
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
  signIn,
  signOut,
  when,
} from '../agents'
import { shortLimit } from '../engine/agents/limit-words'
import { isElapsed, planLimits } from '../engine/agents/limits'
import { renameAccount, useSetup } from '../features/agentset/store'
import { LimitBars } from '../features/usage/LimitBar'
import { showLimit, useLimitDisplay, type LimitDisplay } from '../features/usage/limitDisplay'
import { Fold } from '../Fold'
import { KeyIcon, PencilIcon, PlusIcon, RunningIcon, TrashIcon } from '../icons'
import { ChevronIcon, DotsIcon } from '../pages/NavIcons'
import { possessive } from '../possessive'
import { PRODUCT_NAME } from '../product'
import { ProviderLogo } from '../ProviderLogo'
import { RESET_IN_AGENT_WORDS, ResetInAgent } from '../ResetInAgent'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { Acts } from './Acts'
import { useEscapeCloses } from './escape'
import { AgentRunRows, InstallAct } from './InstallCard'
import { Sign } from './parts'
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

/** Whether its row has anything to open: its limits, or a word about them or about what is wrong. */
const opens = (agent: Agent, account: AgentAccount) =>
  account.limits.length > 0 ||
  (!!account.signedIn && agent.can?.limits !== false) ||
  (!!account.problem && isRawProblem(account.problem))

/** An agent nobody is signed in to: the one thing to do, and nothing else. */
function SignInFirst({ agent, account }: { agent: Agent; account: AgentAccount }) {
  const { problem } = account
  if (problem && checkFailed(account))
    return (
      <div className="f-set__empty f-acc-first">
        <Sign>
          <ProviderLogo src={logoFor(agent)} />
        </Sign>
        <b>{CHECK_FAILED}</b>
        <span title={problem}>{whyItFailed(agent.name, problem)}</span>
        <span className="f-acc-first__acts">
          <button className="yl-set__btn" onClick={refreshAgents}>
            Look again
          </button>
          {/* Some say no more than this while nobody is signed in. */}
          {agent.login && (
            <button className="yl-set__btn" onClick={() => signIn(agent.id, account.id)}>
              Sign in
            </button>
          )}
        </span>
      </div>
    )
  return (
    <div className="f-set__empty f-acc-first">
      <Sign>
        <ProviderLogo src={logoFor(agent)} />
      </Sign>
      <b>Sign in to {agent.name}</b>
      {agent.login ? (
        <>
          <span title={problem && isRawProblem(problem) ? problem : undefined}>
            {problem ? `${plainProblem(problem).replace(/\.$/, '')}. ` : ''}
            {agent.login === 'browser' || agent.loginOpensPage
              ? 'Your browser opens. Sign in there and come back.'
              : `Follow what ${agent.name} asks, here or in your browser.`}
          </span>
          <button className="yl-set__btn" data-ink="" onClick={() => signIn(agent.id, account.id)}>
            Sign in
          </button>
        </>
      ) : (
        <>
          <span>Sign in with its own app or in a terminal, then look again.</span>
          <button className="yl-set__btn" onClick={refreshAgents}>
            Look again
          </button>
        </>
      )}
    </div>
  )
}

/** One account. `alone`: the agent has no other, so it is always open. `arrows`: another one of the
    agent's opens, so a row with nothing to open leaves the arrow's place free. */
function Account({
  agent,
  account,
  now,
  alone,
  arrows,
}: {
  agent: Agent
  account: AgentAccount
  now: number
  alone: boolean
  arrows: boolean
}) {
  const inUse = agent.active === account.id
  const [opened, setOpen] = useState(inUse)
  const open = alone || opened
  const [removing, setRemoving] = useState(false)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const more = useRef<HTMLButtonElement>(null)
  /** What "Reset in <agent>" asks while it waits for the confirming click, under the row. */
  const [resetAsk, setResetAsk] = useState<string | null>(null)
  // The account's name, changed in place on its row; nothing typed takes it back to its address.
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState('')
  const editing = useRef(false)
  useEscapeCloses(removing, () => setRemoving(false))
  const display = useLimitDisplay()
  const state = standingText(account, now, display)
  const name = nameOf(agent, account)
  const canRename = agent.can?.accounts === true
  const startRename = () => {
    editing.current = true
    setRenameError('')
    setRenaming(true)
  }
  const endRename = (value: string | null) => {
    if (!editing.current) return
    editing.current = false
    setRenaming(false)
    if (value === null) return
    const next = value.trim()
    if (next === (account.label ?? '')) return
    void renameAccount(agent.id, account.id, next).then((error) => {
      setRenameError(error ?? '')
      // It is said under the row, which may be closed.
      if (error) setOpen(true)
    })
  }
  const externalKeyProblem = isExternalKeyProblem(account.problem)
  const signedOut = needsSignIn(account)

  // The one thing to do with it now, at the row's end. An open limit-reset dialog is ended the way
  // a sign-in is: its agent stays open after it.
  const act = account.resetTerminal
    ? { label: RESET_IN_AGENT_WORDS.close, run: () => cancelSignIn(agent.id, account.id) }
    : account.signingIn
      ? null
      : signedOut
        ? agent.login
          ? // Loud only where work waits for it: on the account in use.
            { label: 'Sign in', ink: inUse, run: () => signIn(agent.id, account.id) }
          : null
        : !inUse && account.signedIn
          ? { label: 'Use', run: () => chooseAccount(agent.id, account.id) }
          : null

  if (alone && signedOut && !account.signingIn && !account.resetTerminal)
    return (
      <div className="yl-set__account" data-alone="">
        <SignInFirst agent={agent} account={account} />
      </div>
    )

  const canSign = account.signedIn && !account.signingIn && !externalKeyProblem && !!agent.login
  const things: Choice[] = [
    ...(canRename ? [{ id: 'rename', label: 'Rename', icon: <PencilIcon /> }] : []),
    // Claude Code's and the others' own sign-in is signed out in the tool itself.
    ...(canSign && account.builtIn
      ? [{ id: 'again', label: 'Switch account', icon: <KeyIcon /> }]
      : []),
    ...(account.signedIn && !account.builtIn && !!agent.login
      ? [{ id: 'out', label: 'Sign out', icon: <KeyIcon /> }]
      : []),
    ...(account.builtIn ? [] : [{ id: 'remove', label: 'Remove', icon: <TrashIcon /> }]),
  ]

  const who = [
    account.label && account.email,
    // One without a name or an address goes by its plan: that is said once.
    (account.label || account.email) && planName(account.plan),
    account.org,
  ].filter(Boolean)
  // Alone, its limits are right under it: the row says only what they don't.
  const said = alone && !state.high && account.limits.length > 0 ? null : state
  const words = (
    <>
      <Sign>
        <ProviderLogo src={logoFor(agent)} />
      </Sign>
      <span className="yl-set__words">
        <span className="f-set__named">
          <span className="yl-set__name" title={name}>
            {name}
          </span>
          {/* With one account there is nothing to tell apart. */}
          {inUse && !alone && account.signedIn && !signedOut && !externalKeyProblem && (
            <span className="yl-set__tag">In use</span>
          )}
        </span>
        {who.length > 0 && (
          <span className="yl-set__about" title={who.join(' · ')}>
            {who.join(' · ')}
          </span>
        )}
      </span>
      {said && (
        <span
          className="yl-set__state"
          data-high={said.high ? '' : undefined}
          data-whole={said.whole ? '' : undefined}
          title={
            account.problem && isRawProblem(account.problem)
              ? account.problem
              : (said.title ?? (said.of ? `${said.text} · ${said.of}` : said.text))
          }
        >
          {account.signingIn && <RunningIcon kind="chase" />}
          <span className="yl-set__state-text">
            {said.text}
            {/* Which limit it is gives way first in a narrow window. */}
            {said.of && <span className="yl-set__state-of"> · {said.of}</span>}
          </span>
        </span>
      )}
    </>
  )

  return (
    <div
      className="yl-set__account"
      data-open={open ? '' : undefined}
      data-alone={alone || undefined}
    >
      <div
        className="yl-set__line"
        data-big=""
        data-arrow-free={arrows ? '' : undefined}
        data-signs-in={signedOut && act ? '' : undefined}
      >
        {alone || !opens(agent, account) ? (
          <div className="yl-set__row" data-still="">
            {words}
          </div>
        ) : (
          <button
            className="yl-set__row"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open)
              setRemoving(false)
            }}
          >
            {words}
            <ChevronIcon className="yl-dd__chevron" />
          </button>
        )}
        {renaming && (
          <input
            className="f-agentset-rename"
            aria-label="Account name"
            defaultValue={account.label ?? ''}
            placeholder={nameOf(agent, { ...account, label: '' })}
            maxLength={80}
            spellCheck={false}
            autoComplete="off"
            ref={(input) => {
              if (input && document.activeElement !== input) {
                input.focus({ preventScroll: true })
                input.select()
              }
            }}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') endRename(e.currentTarget.value)
              else if (e.key === 'Escape') endRename(null)
            }}
            onBlur={(e) => endRename(e.currentTarget.value)}
          />
        )}
        <ResetInAgent agent={agent} account={account} onAsk={setResetAsk} />
        {act && (
          <button className="yl-set__btn" data-ink={act.ink ? '' : undefined} onClick={act.run}>
            {act.label}
          </button>
        )}
        {things.length > 0 && (
          <>
            <button
              ref={more}
              type="button"
              className="yl-tool f-acc-more-button"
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
                if (id === 'rename') startRename()
                else if (id === 'again') signIn(agent.id, account.id)
                else if (id === 'out') signOut(agent.id, account.id)
                else {
                  setOpen(true)
                  setRemoving(true)
                }
              }}
              onClose={(returnFocus) => {
                setMenu(null)
                if (returnFocus) more.current?.focus({ preventScroll: true })
              }}
            />
          </>
        )}
      </div>

      <Fold>
        {resetAsk && account.resetInAgent && !account.resetTerminal && (
          <div className="f-agentset-signin">
            <p className="yl-set__note f-agentset-signin__step">{resetAsk}</p>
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

      <div className="yl-acc" data-open={open ? '' : undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="f-acc-more">
            {account.limits.length > 0 && (
              <div className="f-acc-limits">
                <LimitBars name={name} limits={account.limits} display={display} now={now} />
              </div>
            )}
            {account.signedIn && account.limits.length === 0 && agent.can?.limits !== false && (
              <p className="yl-set__note">
                {account.metered
                  ? 'This account is billed by what it uses, so no plan limits apply.'
                  : 'Its limits haven’t been read yet.'}
              </p>
            )}
            {account.problem && isRawProblem(account.problem) && (
              <p className="yl-set__note">{account.problem}</p>
            )}
            <Fold>
              {renameError && <p className="yl-set__note yl-set__note--error">{renameError}</p>}
            </Fold>
            <Fold>
              {removing && (
                <Acts at="asks">
                  {/* The server keeps the account's folder and its sign-in unless asked to
                      delete them (`accounts.remove` deleteHome), which this never asks. */}
                  <span>
                    Remove this account from {PRODUCT_NAME}? Its folder and sign-in stay on this
                    computer.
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
        </div>
      </div>
    </div>
  )
}

/** Everyone an agent runs as, and one more. */
export function AgentAccounts({ agent, now }: { agent: Agent; now: number }) {
  const setup = useSetup()
  const about =
    setup.runs.some((one) => one.agent === agent.id) ||
    (agent.installed === true && setup.updates.some((one) => one.agent === agent.id))
  if (agent.installed === false)
    return (
      <div className="yl-set__sheet f-set-agent">
        <div className="f-set__empty f-acc-first">
          <Sign>
            <ProviderLogo src={logoFor(agent)} />
          </Sign>
          <b>{agent.name} isn’t installed</b>
          <InstallAct agent={agent} />
        </div>
        <AgentRunRows agent={agent} />
      </div>
    )
  const alone = agent.accounts.length === 1
  const first = alone && needsSignIn(agent.accounts[0]!)
  const arrows = !alone && agent.accounts.some((account) => opens(agent, account))
  return (
    <div className="f-set-agent">
      {about && (
        <div className="yl-set__sheet">
          <AgentRunRows agent={agent} />
        </div>
      )}
      {agent.problem && <p className="yl-set__hint yl-set__hint--high">{agent.problem}</p>}
      {agent.accounts.map((account) => (
        <div className="yl-set__sheet" key={account.id}>
          <Account agent={agent} account={account} now={now} alone={alone} arrows={arrows} />
        </div>
      ))}
      {agent.can?.accounts !== false && !first && (
        <div className="yl-set__sheet">
          <button
            className="yl-set__add"
            aria-label={`Add account to ${agent.name}`}
            onClick={() => addAccount(agent.id)}
          >
            <span className="yl-set__icon yl-set__plus">
              <PlusIcon />
            </span>
            Add another account
            <span className="yl-set__end">To go on when one is at its limit</span>
          </button>
        </div>
      )}
      <Fold>
        {agent.addProblem && (
          <p
            className="yl-set__hint yl-set__hint--after yl-set__note--error"
            role="alert"
            title={isRawProblem(agent.addProblem) ? agent.addProblem : undefined}
          >
            {isRawProblem(agent.addProblem)
              ? 'The account could not be added. Try again.'
              : agent.addProblem}
          </p>
        )}
      </Fold>
      {agent.version && (
        <p className="yl-set__hint yl-set__hint--after">
          {agent.name} {agent.version.replace(/^\D+/, '')}
        </p>
      )}
    </div>
  )
}
