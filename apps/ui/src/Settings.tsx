import { Fold } from './Fold'
import { Acts } from './settings/Acts'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { panelKeyRows, windowKeyGroups, type KeyRow } from './appKeys'
import type { Agent, AgentAccount, AgentLimit, GitHubStatus } from '@yolren/contracts'
import {
  addAccount,
  cancelSignIn,
  chooseAccount,
  logoFor,
  nameOf,
  readLimits,
  refreshAgents,
  removeAccount,
  signIn,
  signOut,
  useAgents,
  useNow,
  when,
} from './agents'
import {
  notifyLevel,
  setBullets,
  setNotifyLevel,
  setWhileWorking,
  testNotification,
  useBullets,
  whileWorking,
  type NotifyLevel,
  type WhileWorking,
} from './chat/store'
import { setThoughtsShown, useThoughtsShown } from './chat/thoughts'
import { Avatar } from './Avatar'
import { OPEN_MENU } from './chat/escape'
import { INDEX_KEYS, STEP_KEYS } from './chat/navigator'
import { STEER_KEYS } from './chat/whileWorking'
import {
  githubStatus,
  setGitHubPrefs,
  switchGitHub,
  useGitHubAccount,
  useGitHubPrefs,
} from './connect'
import { ArchiveSetting } from './features/sidebar/ArchiveSetting'
import { WAITING_WORDS } from './features/waiting/items'
import { WAITING_PAGE_KEYS } from './features/waiting/keys'
import { setCloseSide, useCloseSide, type CloseSide } from './features/tabs/closeSide'
import { LimitBar } from './features/usage/LimitBar'
import {
  setLimitDisplay,
  showLimit,
  useLimitDisplay,
  type LimitDisplay,
} from './features/usage/limitDisplay'
import { GitHubSignIn } from './GitHubSignIn'
import { host } from './host'
import {
  AgentsIcon,
  BrowserIcon,
  GitHubIcon,
  HistoryIcon,
  InfoIcon,
  KeyboardIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  RunningIcon,
  SettingsIcon,
  ToolIcon,
} from './icons'
import { settingsProjectOf, useWorkspace } from './workspace'
import { ChevronIcon } from './pages/NavIcons'
import { PRODUCT_NAME } from './product'
import { ProviderLogo } from './ProviderLogo'
import { Segments } from './Segments'
import { Phone, PhoneNavIcon } from './settings/Phone'
import { SavedPrompts } from './settings/SavedPrompts'
import { Schedules } from './settings/Schedules'
import { McpServers } from './settings/McpServers'
import { SkillList } from './settings/SkillList'
import { Usage, UsageNavIcon, usageAvailable } from './settings/Usage'
import { RESET_IN_AGENT_WORDS, ResetInAgent } from './ResetInAgent'
import { WINDOWS } from './system'
import { setThemeChoice, useThemeChoice, type ThemeChoice } from './theme'
import { Tip } from './Tip'
import { AddAgentsTool } from './settings/AddAgents'
import { AgentGroups } from './settings/AgentGroups'
import { AgentRunRows } from './settings/InstallCard'
import { Models, ModelsIcon } from './settings/Models'
import { About } from './settings/About'
import { ImportChats, ImportNavIcon } from './settings/ImportChats'
import { BrowserSettings } from './settings/BrowserSettings'
import { browserProfileAvailable } from './features/browser/shell'
import { Appearance as Backdrop, AppearanceNavIcon } from './features/backdrop/Appearance'
import { ReadingSetting } from './features/reading/ReadingSetting'
import { ThemePicker } from './features/themes/ThemePicker'
import { canSetUp, renameAccount } from './features/agentset/store'
import { showOnboardAgain } from './features/onboard/state'
import { closeInnermost, useEscapeCloses } from './settings/escape'
import { SettingsSearch } from './settings/SettingsSearch'
import { Looking } from './settings/Looking'
import { accountCanReadLimits, isElapsed, lastReset } from './engine/agents/limits'
import { keepSettingsScroll, settingsScrollFor } from './settings/place'
import { possessive } from './possessive'
import {
  isExternalKeyProblem,
  isRawProblem,
  isSignInProblem,
  plainProblem,
} from './settings/problem'

const MAC = navigator.userAgent.includes('Mac')

/** An agent's sign-in terminal: loaded only while one runs (it brings the terminal). */

const SignInScreen = lazy(() => import('./settings/SignInScreen'))
/** The terminal's place while it loads, as high as it will be (its 12 lines). */
const SCREEN_ROOM = <div className="f-agentset-signin" style={{ minHeight: 242 }} />

/** What an account's row says about it. `whole`: never cut (the time a limit lifts is the
    point of the line; the name gives way instead), so it is said short, as the sidebar's
    limit card says it ("Back 6:19 PM"), and in full on hover (`title`). */
export function standingText(
  account: AgentAccount,
  now: number,
  display: LimitDisplay = 'used',
): { text: string; title?: string; high?: boolean; whole?: boolean } {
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
  const shared = (account.limits ?? []).filter((limit) => limit.kind !== 'model')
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
  return { text: `${text} · ${limit.label}`, high }
}

function AccountRow({ agent, account, now }: { agent: Agent; account: AgentAccount; now: number }) {
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  /** What "Reset in <agent>" asks while it waits for the confirming click, under the row. */
  const [resetAsk, setResetAsk] = useState<string | null>(null)
  // TasteCode's: the account's name, changed in place on its row (as a chat's is in the
  // sidebar); nothing typed takes it back to its address.
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState('')
  const editing = useRef(false)
  useEscapeCloses(removing, () => setRemoving(false))
  const inUse = agent.active === account.id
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
    void renameAccount(agent.id, account.id, next).then((error) => setRenameError(error ?? ''))
  }

  const externalKeyProblem = isExternalKeyProblem(account.problem)
  const needsSignIn = !externalKeyProblem && (!account.signedIn || isSignInProblem(account.problem))

  // The one thing to do with it now, at the row's end (signing in only where the agent can
  // be signed in from here).
  // TasteCode's: nothing while its sign-in is still being checked ("Checking"), where Sign in
  // or Use would act on a state not known yet.
  // An open limit-reset dialog is ended the way a sign-in is: its agent stays open after it.
  const act =
    account.signingIn || account.resetTerminal
      ? {
          label: account.signingIn ? 'Cancel' : RESET_IN_AGENT_WORDS.close,
          run: () => cancelSignIn(agent.id, account.id),
        }
      : account.signedIn === null && !account.problem
        ? null
        : needsSignIn
          ? agent.login
            ? { label: 'Sign in', ink: true, run: () => signIn(agent.id, account.id) }
            : null
          : !inUse && account.signedIn
            ? { label: 'Use', run: () => chooseAccount(agent.id, account.id) }
            : null

  return (
    <div className="yl-set__account" data-open={open ? '' : undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setRemoving(false)
          }}
        >
          <span className="yl-set__mark" data-on={inUse ? '' : undefined} aria-hidden />
          <span className="yl-set__name">{name}</span>
          {account.plan && <span className="yl-set__plan">{account.plan}</span>}
          {inUse && account.signedIn && !needsSignIn && !externalKeyProblem && (
            <span className="yl-set__tag">In use</span>
          )}
          <span
            className="yl-set__state"
            data-high={state.high ? '' : undefined}
            data-whole={state.whole ? '' : undefined}
            title={
              account.problem && isRawProblem(account.problem)
                ? account.problem
                : (state.title ?? state.text)
            }
          >
            {account.signingIn && <RunningIcon kind="chase" />}
            <span className="yl-set__state-text">{state.text}</span>
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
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
      </div>

      <Fold>
        {resetAsk && account.resetInAgent && !account.resetTerminal && (
          <div className="f-agentset-signin">
            <p className="yl-set__note f-agentset-signin__step">{resetAsk}</p>
          </div>
        )}
      </Fold>
      <Fold>
        {account.signingIn && account.signInTerminal && (
          <Suspense fallback={SCREEN_ROOM}>
            <SignInScreen agent={agent.id} account={account.id} terminal={account.signInTerminal} />
          </Suspense>
        )}
      </Fold>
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
          <div className="yl-set__detail">
            {account.limits.map((limit) =>
              isElapsed(limit, now) ? (
                <div key={limit.id} className="yl-limit">
                  <div className="yl-limit__top">
                    <span>{limit.label}</span>
                    <span className="yl-limit__value">Unknown</span>
                  </div>
                  <span
                    className="yl-limit__track"
                    role="progressbar"
                    aria-label={`${name}, ${limit.label}`}
                    aria-valuetext="Reset passed, refresh to read"
                    aria-valuemin={0}
                    aria-valuemax={100}
                  />
                  <div className="yl-limit__resets">Reset passed · refresh to read</div>
                </div>
              ) : (
                <LimitBar key={limit.id} name={name} limit={limit} display={display} now={now} />
              ),
            )}
            {account.signedIn && account.limits.length === 0 && agent.can?.limits !== false && (
              <p className="yl-set__note">
                {account.metered
                  ? 'This account is billed by what it uses, so no plan limits apply.'
                  : 'Its limits haven’t been read yet.'}
              </p>
            )}
            {account.label && account.email && <p className="yl-set__note">{account.email}</p>}
            {account.org && <p className="yl-set__note">{account.org}</p>}
            {account.problem && isRawProblem(account.problem) && (
              <p className="yl-set__note">{account.problem}</p>
            )}
            <Fold>
              {renameError && <p className="yl-set__note yl-set__note--error">{renameError}</p>}
            </Fold>
            {account.builtIn ? (
              <>
                <p className="yl-set__note">
                  {possessive(agent.name)} own sign-in on this computer.
                  {/* Only an account that is signed in without a sign-in refusal can be signed out there. */}
                  {account.signedIn &&
                    !needsSignIn &&
                    !externalKeyProblem &&
                    ` Sign it out in ${agent.name}.`}
                </p>
                {(canRename ||
                  (agent.login &&
                    !account.signingIn &&
                    account.signedIn &&
                    !externalKeyProblem)) && (
                  <div className="yl-set__ask">
                    {canRename && (
                      <button className="yl-set__btn" onClick={startRename}>
                        Rename
                      </button>
                    )}
                    {agent.login &&
                      !account.signingIn &&
                      account.signedIn &&
                      !externalKeyProblem && (
                        <button
                          className="yl-set__btn"
                          onClick={() => signIn(agent.id, account.id)}
                        >
                          Sign in again
                        </button>
                      )}
                  </div>
                )}
              </>
            ) : removing ? (
              <Acts at="asks">
                {/* TasteCode's: the server keeps the account's folder and its sign-in unless
                    asked to delete them (`accounts.remove` deleteHome), which this never asks. */}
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
            ) : (
              <Acts at="acts">
                {canRename && (
                  <button className="yl-set__btn" onClick={startRename}>
                    Rename
                  </button>
                )}
                {account.signedIn && (
                  <button className="yl-set__btn" onClick={() => signOut(agent.id, account.id)}>
                    Sign out
                  </button>
                )}
                <button className="yl-set__btn" onClick={() => setRemoving(true)}>
                  Remove
                </button>
              </Acts>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function AgentSheet({ agent, now }: { agent: Agent; now: number }) {
  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card">
        <div className="yl-set__agent">
          <span className="yl-set__icon">
            <ProviderLogo src={logoFor(agent)} />
          </span>
          <span className="yl-set__agent-name">{agent.name}</span>
          <span className="yl-set__version">
            {agent.installed === false
              ? 'Not installed'
              : agent.installed === null
                ? 'Looking for it'
                : (agent.version ?? '')}
          </span>
        </div>
        {agent.installed === false ? (
          agent.install && (
            <p className="yl-set__install">
              Install it in a terminal, then come back:{' '}
              <code>{agent.install.command ?? agent.install.url}</code>
            </p>
          )
        ) : (
          <>
            <Fold>{agent.problem && <p className="yl-set__note">{agent.problem}</p>}</Fold>
            {agent.accounts.map((account) => (
              <AccountRow key={account.id} agent={agent} account={account} now={now} />
            ))}
          </>
        )}
        <AgentRunRows agent={agent} />
      </div>
      {agent.installed !== false && agent.can?.accounts !== false && (
        <button className="yl-set__add" onClick={() => addAccount(agent.id)}>
          <span className="yl-set__icon">
            <PlusIcon />
          </span>
          Add account
        </button>
      )}
      <Fold>
        {agent.addProblem && (
          <p
            className="yl-set__note yl-set__note--error"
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

/** A setting that's on or off: its name, what it does under it, a switch at the end. */
export function Toggle({
  label,
  detail,
  on,
  onChange,
}: {
  label: string
  detail: string
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button
      className="yl-set__toggle"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
    >
      <span className="yl-set__words">
        <span className="yl-set__label">{label}</span>
        <span className="yl-set__about">{detail}</span>
      </span>
      <span className="yl-switch" data-on={on ? '' : undefined} aria-hidden />
    </button>
  )
}

/** Every page Settings has; the search index (settings/SettingsSearch.tsx) must know each one. */
export const SETTINGS_SECTION_IDS = [
  'general',
  'appearance',
  'agents',
  'import',
  'models',
  'usage',
  'connections',
  'github',
  'phone',
  'skills',
  'schedules',
  'browser',
  'shortcuts',
  'about',
] as const

export type SettingsSection = (typeof SETTINGS_SECTION_IDS)[number]

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'general', label: 'General', icon: <SettingsIcon /> },
  { id: 'appearance', label: 'Appearance', icon: <AppearanceNavIcon /> },
  { id: 'agents', label: 'Agents', icon: <AgentsIcon /> },
  ...(host.engine
    ? [{ id: 'import' as const, label: 'Import chats', icon: <ImportNavIcon /> }]
    : []),
  { id: 'models', label: 'Models', icon: <ModelsIcon /> },
  ...(usageAvailable ? [{ id: 'usage' as const, label: 'Usage', icon: <UsageNavIcon /> }] : []),
  { id: 'connections', label: 'Connections', icon: <PlugIcon /> },
  { id: 'github', label: 'GitHub', icon: <GitHubIcon /> },
  { id: 'phone', label: 'Phone', icon: <PhoneNavIcon /> },
  { id: 'skills', label: 'Skills', icon: <ToolIcon /> },
  { id: 'schedules', label: 'Schedules', icon: <HistoryIcon /> },
  ...(browserProfileAvailable()
    ? [{ id: 'browser' as const, label: 'Browser', icon: <BrowserIcon /> }]
    : []),
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: <KeyboardIcon /> },
  { id: 'about', label: 'About', icon: <InfoIcon /> },
]

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="yl-set__heading">
      <h2>{title}</h2>
      {children}
    </div>
  )
}

const LOOKS: { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
]

const SYSTEM_NAME = MAC ? 'your Mac' : WINDOWS ? 'Windows' : 'your system'

function LookPreview({ look }: { look: 'light' | 'dark' }) {
  return (
    <span className="yl-look__shot" data-look={look} aria-hidden>
      <span className="yl-look__rail">
        <i data-on />
        <i />
        <i />
      </span>
      <span className="yl-look__page">
        <i />
        <i />
        <span className="yl-look__box" />
      </span>
    </span>
  )
}

function Appearance() {
  const choice = useThemeChoice()
  return (
    <>
      <Heading title="Appearance" />
      <p className="yl-set__hint">System follows {SYSTEM_NAME}, light or dark, as it changes.</p>
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-looks" role="radiogroup" aria-label="Appearance">
          {LOOKS.map((one) => (
            <button
              key={one.id}
              className="yl-look"
              role="radio"
              aria-checked={choice === one.id}
              onClick={() => setThemeChoice(one.id)}
            >
              <span className="yl-look__frame">
                {one.id === 'system' ? (
                  <>
                    <LookPreview look="light" />
                    <span className="yl-look__half">
                      <LookPreview look="dark" />
                    </span>
                  </>
                ) : (
                  <LookPreview look={one.id} />
                )}
              </span>
              <span className="yl-look__label">{one.label}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

const NOTIFY: { id: NotifyLevel; label: string; detail: string }[] = [
  { id: 'all', label: 'Every chat', detail: 'When one finishes, needs you or stops on an error' },
  {
    id: 'needs-you',
    label: 'Only when a chat needs you',
    detail: 'A question, or a step to allow',
  },
  { id: 'off', label: 'Off', detail: 'No notifications' },
]

const WHILE: { id: WhileWorking; label: string; detail: string }[] = [
  {
    id: 'queue',
    label: 'Send after it finishes',
    detail: 'It waits over the chat box until the turn ends',
  },
  { id: 'now', label: 'Send now', detail: 'Stops the agent and sends it straight away' },
]

function General() {
  const [level, setLevel] = useState(notifyLevel)
  const display = useLimitDisplay()
  const closeSide = useCloseSide()
  const [tested, setTested] = useState<'sent' | 'blocked' | null>(null)
  const bullets = useBullets()
  const thoughts = useThoughtsShown()
  const [busy, setBusy] = useState(whileWorking)
  return (
    <>
      <Appearance />

      <Heading title="Tabs" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="f-tabs-side">
            <span className="yl-set__words">
              <span className="yl-set__label">Close button</span>
              <span className="yl-set__about">The side of a tab its × shows on.</span>
            </span>
            <Segments<CloseSide>
              label="Close button"
              value={closeSide}
              onChange={setCloseSide}
              options={[
                { id: 'left', label: 'Left' },
                { id: 'right', label: 'Right' },
              ]}
            />
          </div>
        </div>
      </div>

      <Heading title="Notifications" />
      <p className="yl-set__hint">
        When a chat stops working while you’re in another app, a notification says so. Pressing it
        brings the chat up.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card" role="radiogroup" aria-label="Notifications">
          {NOTIFY.map((one) => (
            <button
              key={one.id}
              className="yl-set__toggle"
              role="radio"
              aria-checked={level === one.id}
              onClick={() => {
                setLevel(one.id)
                setNotifyLevel(one.id)
              }}
            >
              <span className="yl-set__words">
                <span className="yl-set__label">{one.label}</span>
                <span className="yl-set__about">{one.detail}</span>
              </span>
              <span className="yl-radio" data-on={level === one.id || undefined} aria-hidden />
            </button>
          ))}
        </div>
        <button
          className="yl-set__add"
          disabled={level === 'off'}
          onClick={() => void testNotification().then((ok) => setTested(ok ? 'sent' : 'blocked'))}
        >
          <span className="yl-set__icon">
            <SendTestIcon />
          </span>
          Send a test
          <span className="yl-set__end" key={tested ?? ''}>
            {tested === 'sent'
              ? // TasteCode's: Windows shows notifications at the bottom right.
                `Sent: look at the ${WINDOWS ? 'bottom' : 'top'} right of your screen`
              : tested === 'blocked'
                ? 'Your browser blocks them'
                : ''}
          </span>
        </button>
      </div>
      {MAC && host.available && (
        <p className="yl-set__hint yl-set__hint--after">
          Nothing came? Allow {PRODUCT_NAME}’s notifications in System Settings, Notifications.
        </p>
      )}
      <Heading title="Usage" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="f-usage-limits">
            <span className="yl-set__words">
              <span className="yl-set__label">Plan limits</span>
              <span className="yl-set__about">Applies to all accounts on this device.</span>
            </span>
            <Segments<LimitDisplay>
              label="Plan limits"
              value={display}
              onChange={setLimitDisplay}
              options={[
                { id: 'used', label: 'Used' },
                { id: 'remaining', label: 'Remaining' },
              ]}
            />
          </div>
        </div>
      </div>

      <ArchiveSetting />

      <Heading title="Chat" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Bullet lists as you type"
            detail="A - at a line’s start turns into a bullet, and ⇧↵ starts the next one."
            on={bullets}
            onChange={setBullets}
          />
          <Toggle
            label="Show thinking"
            detail="What an agent thought between its steps, to open and read."
            on={thoughts}
            onChange={setThoughtsShown}
          />
        </div>
      </div>

      <SavedPrompts />

      <Heading title="While an agent works" />
      <p className="yl-set__hint">
        What a message you send does when the agent is still working. Either way, a queued message
        has Send now over the chat box.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card" role="radiogroup" aria-label="While an agent works">
          {WHILE.map((one) => (
            <button
              key={one.id}
              className="yl-set__toggle"
              role="radio"
              aria-checked={busy === one.id}
              onClick={() => {
                setBusy(one.id)
                setWhileWorking(one.id)
              }}
            >
              <span className="yl-set__words">
                <span className="yl-set__label">{one.label}</span>
                <span className="yl-set__about">{one.detail}</span>
              </span>
              <span className="yl-radio" data-on={busy === one.id || undefined} aria-hidden />
            </button>
          ))}
        </div>
      </div>

      {canSetUp() && (
        <>
          <Heading title="First start" />
          <div className="yl-set__sheet">
            <div className="yl-set__card">
              <div className="f-agentset-pick">
                <span className="yl-set__words">
                  <span className="yl-set__label">Welcome steps</span>
                  <span className="yl-set__about">
                    Agents, earlier chats and a first project, as on the first start
                  </span>
                </span>
                <button className="yl-set__btn" onClick={showOnboardAgain}>
                  Show again
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  )
}

function SendTestIcon() {
  return (
    <svg className="nd-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <path d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5v2.4L2.3 10.6A.75.75 0 0 0 3 11.75h10a.75.75 0 0 0 .7-1.15L12.5 8.4V6A4.5 4.5 0 0 0 8 1.5ZM6.25 12.75a1.75 1.75 0 0 0 3.5 0h-3.5Z" />
    </svg>
  )
}

function Agents() {
  const { known, complete, agents } = useAgents()
  const now = useNow()
  // Request non-forced visible limit reads once per signed-in account as this view opens:
  // the server reuses fresh cached values within its interval and fills in missing or stale
  // windows (e.g. a weekly limit when only a live 5-hour event arrived). And once more after each
  // reset: what was read before it says nothing any more.
  const askedLimits = useRef(new Set<string>())
  useEffect(() => {
    if (!complete) return
    for (const agent of agents) {
      for (const account of agent.accounts) {
        if (!accountCanReadLimits(agent, account)) continue
        const key = [agent.id, account.id, lastReset(account, now)].join('\u0000')
        if (askedLimits.current.has(key)) continue
        askedLimits.current.add(key)
        readLimits(agent.id, account.id)
      }
    }
  }, [complete, agents, now])
  return (
    <>
      <Heading title="Agents">
        <AddAgentsTool />
        <button className="yl-tool" aria-label="Read limits again" onClick={refreshAgents}>
          <RefreshIcon />
          <Tip label="Read limits again" end />
        </button>
      </Heading>
      {host.demo && (
        <p className="yl-set__hint">
          Examples: agents connect in the desktop app. Here, signing in just works.
        </p>
      )}
      {known ? (
        agents.map((agent) => <AgentSheet key={agent.id} agent={agent} now={now} />)
      ) : (
        <Looking />
      )}
      <AgentGroups />
    </>
  )
}

// TasteCode's: dev's own Settings modules (settings/McpServers.tsx, SkillList.tsx,
// ApiConnection.tsx, pr/Review.tsx) still use this and `Segments` of his earlier helpers.
export { Segments } from './Segments'

/** A form's field: its label over it, on the soft grey. */
export function Field({
  label,
  value,
  placeholder,
  onChange,
  mono,
  focus,
}: {
  label: string
  value: string
  placeholder: string
  onChange: (value: string) => void
  mono?: boolean
  focus?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!focus) return
    const timer = setTimeout(() => input.current?.focus({ preventScroll: true }), 60)
    return () => clearTimeout(timer)
  }, [focus])
  return (
    <label className="yl-np__field">
      <span className="yl-np__label">{label}</span>
      <input
        ref={input}
        className="yl-np__input"
        data-mono={mono || undefined}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}

function useFolder() {
  const workspace = useWorkspace()
  const real = settingsProjectOf(workspace)
  return { cwd: real?.id ?? '', name: real?.name ?? null }
}

// Each page shows only what every agent's chats load, per agent and account, as TasteCode's
// server reads it (settings/McpServers.tsx, settings/SkillList.tsx). An earlier group above
// them asked the host to start Claude Code on its default configuration (~/.claude), so it
// showed and changed a configuration the chats might not use at all, and told a user without
// Claude Code that it wasn't installed.
function Connections() {
  const { cwd, name } = useFolder()
  return <McpServers cwd={cwd} project={name} />
}

function Skills() {
  const { cwd, name } = useFolder()
  return <SkillList cwd={cwd} project={name} />
}

function GitHub() {
  const prefs = useGitHubPrefs()
  const account = useGitHubAccount()
  const [status, setStatus] = useState<GitHubStatus | null>(null)
  const [reading, setReading] = useState(false)
  const [switching, setSwitching] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const read = async () => {
    setReading(true)
    setStatus(await githubStatus())
    setReading(false)
  }

  useEffect(() => {
    void read()
  }, [account])

  const use = async (login: string) => {
    setSwitching(login)
    setError(null)
    const done = await switchGitHub(login)
    setSwitching(null)
    if (!done.ok) setError(done.error ?? 'gh couldn’t switch.')
  }

  const signedOutAll = status?.state === 'signed-out' && status.accounts.length > 0
  const canSignIn = status && status.state !== 'no-gh' && status.state !== 'failed'

  return (
    <>
      <Heading title="GitHub">
        <button
          className="yl-tool"
          aria-label="Check again"
          disabled={reading}
          onClick={() => void read()}
        >
          <RefreshIcon />
          <Tip label="Check again" end />
        </button>
      </Heading>
      <p className="yl-set__hint">
        Pull requests, checkouts and reviews go through GitHub’s command-line tool, gh, signed in as
        you. {PRODUCT_NAME} never sees your token: gh keeps it and asks GitHub itself.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="yl-set__agent">
            <span className="yl-set__icon">
              <GitHubIcon />
            </span>
            <span className="yl-set__agent-name">GitHub CLI</span>
            <span className="yl-set__version">
              {!status
                ? 'Looking for it'
                : status.state === 'no-gh'
                  ? 'Not installed'
                  : (status.version ?? '')}
            </span>
          </div>
          <Fold>
            {!status ? null : status.state === 'no-gh' ? (
              <p className="yl-set__install">
                Install it in a terminal, then check again:{' '}
                <code>{MAC ? 'brew install gh' : 'winget install GitHub.cli'}</code>
              </p>
            ) : status.state === 'failed' ? (
              <p className="yl-set__install">{status.error || 'gh didn’t answer.'}</p>
            ) : status.accounts.length === 0 ? (
              <p className="yl-set__install">Not signed in yet.</p>
            ) : (
              status.accounts.map((one) => (
                <div key={one.login} className="yl-set__account">
                  <div className="yl-set__line">
                    <div className="yl-set__row" data-still="">
                      {one.active && status.avatar ? (
                        <Avatar who={one.login} src={status.avatar} size={16} />
                      ) : (
                        <span
                          className="yl-set__mark"
                          data-on={one.active ? '' : undefined}
                          aria-hidden
                        />
                      )}
                      <span className="yl-set__name">{one.login}</span>
                      {one.active && status.name && (
                        <span className="yl-set__plan">{status.name}</span>
                      )}
                      {one.active && one.ok && <span className="yl-set__tag">In use</span>}
                      <span className="yl-set__state" data-high={!one.ok || undefined}>
                        {switching === one.login && <RunningIcon kind="chase" />}
                        {one.ok ? 'Signed in' : 'Sign-in expired'}
                      </span>
                    </div>
                    {!one.active && one.ok && (
                      <button
                        className="yl-set__btn"
                        disabled={switching !== null}
                        onClick={() => void use(one.login)}
                      >
                        Use
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </Fold>
        </div>
        <Fold>
          {canSignIn && (
            <GitHubSignIn
              look="row"
              label={
                signedOutAll
                  ? 'Sign in again'
                  : status.accounts.length
                    ? 'Add another account'
                    : 'Sign in with GitHub'
              }
              onDone={() => void read()}
            />
          )}
        </Fold>
      </div>
      <Fold>
        {error && <p className="yl-set__hint yl-set__hint--after yl-set__hint--high">{error}</p>}
      </Fold>
      <Fold>
        {status && status.accounts.length > 0 && (
          <p className="yl-set__hint yl-set__hint--after">
            The sign-in is gh’s, shared with your terminal. To sign out, run{' '}
            <code>gh auth logout</code> there.
          </p>
        )}
      </Fold>

      <Heading title="Pull requests" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Show drafts"
            detail="Pull requests still marked as drafts, yours and the ones waiting for your review."
            on={prefs.drafts}
            onChange={(on) => setGitHubPrefs({ drafts: on })}
          />
          <Toggle
            label="Only repositories opened here"
            detail={`Hide pull requests whose repository isn’t one of the folders you’ve opened in ${PRODUCT_NAME}.`}
            on={prefs.onlyOpened}
            onChange={(on) => setGitHubPrefs({ onlyOpened: on })}
          />
        </div>
      </div>
    </>
  )
}

const mod = (key: string) => (MAC ? `⌘${key}` : `Ctrl ${key}`)
const pairs = (rows: KeyRow[]) => rows.map((row) => [row.label, row.keys] as [string, string])

function shortcutGroups(): { name: string; keys: [string, string][] }[] {
  return [
    ...windowKeyGroups().map((group) => ({ name: group.name, keys: pairs(group.rows) })),
    {
      name: 'Chat',
      keys: [
        ['Send', '↵'],
        ['Send now, into the running turn', STEER_KEYS],
        ['New line', '⇧↵'],
        ['Your last message again, in an empty box', '↑'],
        ['Commands', '/'],
        ['Find in the chat', mod('F')],
        ['Your previous message', STEP_KEYS.up],
        ['Your next message', STEP_KEYS.down],
        ['Go to a message', INDEX_KEYS],
        ['Stop the agent', `${mod('.')}  or  esc`],
      ],
    },
    {
      name: 'Right panel',
      keys: pairs(panelKeyRows()),
    },
    { name: WAITING_WORDS.title, keys: WAITING_PAGE_KEYS },
    {
      name: 'Files',
      keys: [
        ['Go to file', mod('P')],
        ['Save', mod('S')],
        ['Ask the agent about the selection', mod('K')],
        ['Go to line', MAC ? '⌃G' : 'Ctrl G'],
        ['Find', mod('F')],
        ['Rename', 'F2'],
      ],
    },
  ]
}

function Shortcuts() {
  return (
    <>
      {shortcutGroups().map((group) => (
        <div key={group.name}>
          <Heading title={group.name} />
          <div className="yl-set__sheet">
            <div className="yl-set__card yl-set__keys">
              {group.keys.map(([label, keys]) => (
                <div key={label} className="yl-set__keyrow">
                  <span>{label}</span>
                  <span className="yl-set__caps">
                    {keys.split(/\s{2}or\s{2}/).map((one, at) => (
                      <span key={one} className="yl-set__cap-group">
                        {at > 0 && <span className="yl-set__or">or</span>}
                        <kbd className="yl-dd__key">{one}</kbd>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      ))}
    </>
  )
}

/** What the user does that ends putting Settings back where it was scrolled. */
const TAKES_OVER = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const

/**
 * TasteCode's: scrolls `body` back to `top`. A section's rows can come a little later (the
 * agents, the models), so it tries again until the page is tall enough, for about a second and
 * a half, or until the user scrolls or clicks. Timers, not frames: they run in a window that
 * is not in front too. Returns the stop; `done` is called once it stops.
 */
function putBack(body: HTMLElement, top: number, done: () => void): () => void {
  let timer = 0
  let tries = 0
  let over = false
  const stop = () => {
    if (over) return
    over = true
    window.clearTimeout(timer)
    for (const name of TAKES_OVER) body.removeEventListener(name, stop)
    done()
  }
  const step = () => {
    body.scrollTop = top
    if (Math.abs(body.scrollTop - top) < 1 || ++tries > 60) return stop()
    timer = window.setTimeout(step, 25)
  }
  for (const name of TAKES_OVER) body.addEventListener(name, stop, { passive: true })
  step()
  return stop
}

export function Settings({
  onClose,
  section: askedIn,
  run: runIn,
  onSection,
}: {
  onClose: () => void
  section?: SettingsSection
  run?: number
  /** TasteCode's: the section the user picked here, for the shell to keep while the app runs. */
  onSection?: (section: SettingsSection) => void
}) {
  const asked = askedIn ?? 'general'
  const run = runIn ?? 0
  const [section, setSection] = useState<SettingsSection>(asked)
  const [taken, setTaken] = useState(run)
  if (run !== taken) {
    setTaken(run)
    setSection(asked)
  }
  const pick = (id: SettingsSection) => {
    setSection(id)
    onSection?.(id)
  }
  const page = useRef<HTMLDivElement>(null)

  useEffect(() => page.current?.focus({ preventScroll: true }), [])

  // TasteCode's: when it comes back, it is put back where it was scrolled (settings/place.ts);
  // another section starts at its top.
  const place = useRef({ section, run })
  place.current = { section, run }
  const puttingBack = useRef<(() => void) | null>(null)
  const drawn = useRef<SettingsSection | null>(null)
  useLayoutEffect(() => {
    const body = page.current?.closest<HTMLElement>('.nd-body')
    if (!body) return
    puttingBack.current?.()
    // Its tab coming back runs this again for the section it left; only another one starts
    // at its top.
    const top =
      drawn.current === null || drawn.current === section ? settingsScrollFor(section, run) : 0
    drawn.current = section
    if (top <= 0) body.scrollTo({ top: 0 })
    else {
      let stop = () => {}
      puttingBack.current = () => stop()
      stop = putBack(body, top, () => (puttingBack.current = null))
    }
    return () => {
      // Read before its tab hides it: hidden, it has no height left to be scrolled in.
      if (!puttingBack.current) keepSettingsScroll(section, place.current.run, body.scrollTop)
    }
  }, [section])
  useEffect(() => {
    const body = page.current?.closest<HTMLElement>('.nd-body')
    if (!body) return
    const keep = () => {
      if (!puttingBack.current)
        keepSettingsScroll(place.current.section, place.current.run, body.scrollTop)
    }
    body.addEventListener('scroll', keep, { passive: true })
    return () => {
      body.removeEventListener('scroll', keep)
      puttingBack.current?.()
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      // Another page is up and this one is only fading out: the key is that page's.
      if (page.current?.closest('.yl-page[inert]')) return
      // A menu or a field of its own takes Escape first.
      if (document.querySelector(OPEN_MENU)) return
      if (
        (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')
      ) {
        ;(e.target as HTMLElement).blur()
        return
      }
      e.preventDefault()
      // A confirmation or a form open in a page closes first.
      if (closeInnermost()) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="yl-set" ref={page} tabIndex={-1} role="region" aria-label="Settings">
      <div className="yl-edge" aria-hidden />
      <header className="yl-set__head">
        <h1 className="yl-set__title">Settings</h1>
        {/* TasteCode's: search across every section (settings/SettingsSearch.tsx). */}
        <SettingsSearch sections={SECTIONS} onGo={pick} />
        <button className="yl-set__btn" onClick={onClose}>
          Done
        </button>
      </header>
      <div className="yl-set__layout">
        <nav className="yl-set__nav" aria-label="Sections">
          {SECTIONS.map((one) => (
            <button
              key={one.id}
              className="yl-set__navrow yl-hov"
              aria-current={section === one.id ? 'page' : undefined}
              onClick={() => pick(one.id)}
            >
              <span className="yl-set__icon">{one.icon}</span>
              {one.label}
            </button>
          ))}
        </nav>
        <div className="yl-set__content" key={section}>
          {section === 'general' && <General />}
          {section === 'appearance' && (
            <>
              <ThemePicker />
              <Backdrop />
              <ReadingSetting />
            </>
          )}
          {section === 'agents' && <Agents />}
          {section === 'import' && <ImportChats />}
          {section === 'models' && <Models />}
          {section === 'usage' && <Usage />}
          {section === 'connections' && <Connections />}
          {section === 'github' && <GitHub />}
          {section === 'phone' && <Phone />}
          {section === 'skills' && <Skills />}
          {section === 'schedules' && <Schedules />}
          {section === 'browser' && <BrowserSettings />}
          {section === 'shortcuts' && <Shortcuts />}
          {section === 'about' && <About />}
        </div>
      </div>
    </div>
  )
}
