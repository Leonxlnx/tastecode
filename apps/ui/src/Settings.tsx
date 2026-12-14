import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type {
  Agent,
  AgentAccount,
  GitHubStatus,
  McpScope,
  McpServer,
  Skill,
} from '@yolren/contracts'
import {
  addAccount,
  cancelSignIn,
  chooseAccount,
  logoFor,
  nameOf,
  refreshAgents,
  removeAccount,
  resets,
  signIn,
  signOut,
  tightest,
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
import { Avatar } from './Avatar'
import {
  addServer,
  createSkill,
  githubStatus,
  listServers,
  listSkills,
  removeServer,
  setGitHubPrefs,
  switchGitHub,
  trashSkill,
  useGitHubAccount,
  useGitHubPrefs,
} from './connect'
import { ArchiveSetting } from './features/sidebar/ArchiveSetting'
import { GitHubSignIn } from './GitHubSignIn'
import { host, revealEntry } from './host'
import {
  AgentsIcon,
  BrowserIcon,
  FailedIcon,
  GitHubIcon,
  GlobeIcon,
  InfoIcon,
  KeyboardIcon,
  KeyIcon,
  LaptopIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  RunningIcon,
  SettingsIcon,
  SlashIcon,
  TerminalIcon,
  ToolIcon,
} from './icons'
import { projectOf, useWorkspace } from './workspace'
import { panelTools } from './RightPanel'
import { ChoiceMenu, type Choice } from './ChoiceMenu'
import { ChevronIcon, FolderIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { joinPath, shortPath } from './paths'
import { PRODUCT_NAME } from './product'
import { ProviderLogo } from './ProviderLogo'
import { Phone, PhoneNavIcon } from './settings/Phone'
import { McpServers } from './settings/McpServers'
import { SkillList } from './settings/SkillList'
import { Usage, UsageNavIcon, usageAvailable } from './settings/Usage'
import { SHOW_IN, TRASH } from './system'
import { Tip } from './Tip'
import { AddAgentsTool } from './settings/AddAgents'
import { AgentGroups } from './settings/AgentGroups'
import { AgentRunRows } from './settings/InstallCard'
import { Models, ModelsIcon } from './settings/Models'
import { About } from './settings/About'
import { BrowserSettings } from './settings/BrowserSettings'
import { browserProfileAvailable } from './features/browser/shell'
import { Appearance, AppearanceNavIcon } from './features/backdrop/Appearance'
import { renameAccount } from './features/agentset/store'

const MAC = navigator.userAgent.includes('Mac')

const HIGH = 80

function standingText(account: AgentAccount, now: number): { text: string; high?: boolean } {
  if (account.signingIn)
    return { text: account.signingIn === 'browser' ? 'Waiting for your browser' : 'Starting' }
  if (account.problem) return { text: account.problem, high: true }
  if (account.signedIn === null) return { text: 'Checking' }
  if (!account.signedIn) return { text: 'Signed out' }
  if (account.metered) return { text: 'Billed by use' }
  if (account.standing === 'held' || account.standing === 'spent') {
    const back = account.until && account.until > now ? `, back ${when(account.until, now)}` : ''
    return { text: `At its limit${back}`, high: true }
  }
  const limit = tightest(account)
  if (!limit) return { text: 'Signed in' }
  return { text: `${limit.percent}% · ${limit.label}`, high: limit.percent >= HIGH }
}

function AccountRow({ agent, account, now }: { agent: Agent; account: AgentAccount; now: number }) {
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  // TasteCode's: the account's name, changed in place on its row (as a chat's is in the
  // sidebar); nothing typed takes it back to its address.
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState('')
  const editing = useRef(false)
  const inUse = agent.active === account.id
  const state = standingText(account, now)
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

  // The one thing to do with it now, at the row's end (signing in only where the agent can
  // be signed in from here).
  const act = account.signingIn
    ? { label: 'Cancel', run: () => cancelSignIn(agent.id, account.id) }
    : !account.signedIn
      ? agent.login
        ? { label: 'Sign in', ink: true, run: () => signIn(agent.id, account.id) }
        : null
      : !inUse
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
          {inUse && account.signedIn && <span className="yl-set__tag">In use</span>}
          <span
            className="yl-set__state"
            data-high={state.high ? '' : undefined}
            title={state.text}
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
            placeholder={account.email ?? account.plan ?? agent.name}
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
              if (e.key === 'Enter') endRename(e.currentTarget.value)
              else if (e.key === 'Escape') endRename(null)
            }}
            onBlur={(e) => endRename(e.currentTarget.value)}
          />
        )}
        {act && (
          <button className="yl-set__btn" data-ink={act.ink ? '' : undefined} onClick={act.run}>
            {act.label}
          </button>
        )}
      </div>

      <div className="yl-acc" data-open={open ? '' : undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            {account.limits.map((limit) => (
              <div
                key={limit.id}
                className="yl-limit"
                data-high={limit.percent >= HIGH ? '' : undefined}
              >
                <div className="yl-limit__top">
                  <span>{limit.label}</span>
                  <span className="yl-limit__value">{limit.percent}%</span>
                </div>
                <span
                  className="yl-limit__track"
                  role="progressbar"
                  aria-label={`${name}, ${limit.label}`}
                  aria-valuenow={limit.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <span className="yl-limit__fill" style={{ width: `${limit.percent}%` }} />
                </span>
                <div className="yl-limit__resets">{resets(limit.resetsAt, now)}</div>
              </div>
            ))}
            {account.signedIn && account.limits.length === 0 && agent.can?.limits !== false && (
              <p className="yl-set__note">
                {account.metered
                  ? 'This account is billed by what it uses, so no plan limits apply.'
                  : 'Its limits haven’t been read yet.'}
              </p>
            )}
            {account.label && account.email && <p className="yl-set__note">{account.email}</p>}
            {account.org && <p className="yl-set__note">{account.org}</p>}
            {renameError && <p className="yl-set__note yl-set__note--error">{renameError}</p>}
            {account.builtIn ? (
              <>
                <p className="yl-set__note">
                  {agent.name}’s own sign-in on this computer. Sign it out in {agent.name}.
                </p>
                {canRename && (
                  <div className="yl-set__ask">
                    <button className="yl-set__btn" onClick={startRename}>
                      Rename
                    </button>
                  </div>
                )}
              </>
            ) : removing ? (
              <div className="yl-set__ask">
                <span>Remove this account and its settings from {PRODUCT_NAME}?</span>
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
              </div>
            ) : (
              <div className="yl-set__ask">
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
              </div>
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
            {agent.problem && <p className="yl-set__note">{agent.problem}</p>}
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

export type SettingsSection =
  | 'general'
  | 'appearance'
  | 'agents'
  | 'models'
  | 'usage'
  | 'connections'
  | 'github'
  | 'phone'
  | 'skills'
  | 'browser'
  | 'shortcuts'
  | 'about'

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'general', label: 'General', icon: <SettingsIcon /> },
  { id: 'appearance', label: 'Appearance', icon: <AppearanceNavIcon /> },
  { id: 'agents', label: 'Agents', icon: <AgentsIcon /> },
  { id: 'models', label: 'Models', icon: <ModelsIcon /> },
  ...(usageAvailable ? [{ id: 'usage' as const, label: 'Usage', icon: <UsageNavIcon /> }] : []),
  { id: 'connections', label: 'Connections', icon: <PlugIcon /> },
  { id: 'github', label: 'GitHub', icon: <GitHubIcon /> },
  { id: 'phone', label: 'Phone', icon: <PhoneNavIcon /> },
  { id: 'skills', label: 'Skills', icon: <ToolIcon /> },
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
  const [tested, setTested] = useState<'sent' | 'blocked' | null>(null)
  const bullets = useBullets()
  const [busy, setBusy] = useState(whileWorking)
  return (
    <>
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
              ? 'Sent: look at the top right of your screen'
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
        </div>
      </div>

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
  const { known, agents } = useAgents()
  const now = useNow()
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
        <p className="yl-set__hint">Looking for your agents…</p>
      )}
      <AgentGroups />
    </>
  )
}

function MenuChip<T extends string>({
  label,
  value,
  choices,
  width,
  disabled,
  onPick,
}: {
  label: string
  value: T
  choices: (Choice & { id: T })[]
  width: number
  disabled?: boolean
  onPick: (id: T) => void
}) {
  const chip = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const [changed, setChanged] = useState(false)
  const on = choices.find((one) => one.id === value) ?? choices[0]!
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="yl-chat__chip yl-set__chip"
        aria-label={`${label}: ${on.label}`}
        aria-haspopup="dialog"
        aria-expanded={!!menu}
        disabled={disabled}
        onClick={(e) => setMenu((open) => (open ? null : { fromKeys: e.detail === 0 }))}
      >
        <span key={on.id} className="yl-chat__chip-icon" data-fresh={changed || undefined}>
          {on.icon}
        </span>
        <SwapText text={on.label} />
        <ChevronIcon size={12} className="yl-np__kind-chevron" />
      </button>
      <ChoiceMenu
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={chip}
        label={label}
        width={width}
        twoLine
        choices={choices}
        value={value}
        onPick={(id) => {
          if (id !== value) setChanged(true)
          onPick(id as T)
        }}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) chip.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}

function NewCard({
  icon,
  name,
  namePlaceholder,
  detail,
  detailPlaceholder,
  mono,
  focus,
  onName,
  onDetail,
}: {
  icon: ReactNode
  name: string
  namePlaceholder: string
  detail: string
  detailPlaceholder: string
  mono?: boolean
  focus: boolean
  onName: (value: string) => void
  onDetail: (value: string) => void
}) {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!focus) return
    const timer = setTimeout(() => field.current?.focus({ preventScroll: true }), 60)
    return () => clearTimeout(timer)
  }, [focus])
  return (
    <div className="yl-set__new">
      <span className="yl-np__glyph yl-set__glyph" aria-hidden>
        {icon}
      </span>
      <div className="yl-set__new-words">
        <input
          ref={field}
          className="yl-np__title yl-set__new-name"
          value={name}
          placeholder={namePlaceholder}
          aria-label="Name"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onName(e.target.value)}
        />
        <input
          className="yl-set__new-detail"
          data-mono={mono || undefined}
          value={detail}
          placeholder={detailPlaceholder}
          aria-label={detailPlaceholder}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onDetail(e.target.value)}
        />
      </div>
    </div>
  )
}

function Note({ text }: { text: string }) {
  const [shown, setShown] = useState(text)
  if (text && text !== shown) setShown(text)
  return (
    <div className="yl-acc" data-open={text ? '' : undefined}>
      <div className="yl-acc__inner">
        <p className="yl-np__error yl-set__new-note" role="alert">
          {shown}
        </p>
      </div>
    </div>
  )
}

// TasteCode's: dev's own Settings modules (settings/McpServers.tsx, SkillList.tsx,
// ApiConnection.tsx, pr/Review.tsx) still use these two of his earlier helpers.
/** A segmented choice: a grey well, the one picked on a white pill that glides there. */
export function Segments<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { id: T; label: string }[]
  onChange: (value: T) => void
  label: string
}) {
  const row = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLSpanElement>(null)
  const placed = useRef(false)
  useLayoutEffect(() => {
    const on = row.current?.querySelector<HTMLElement>(`[data-id='${value}']`)
    if (!on || !pill.current) return
    pill.current.style.translate = `${on.offsetLeft}px 0`
    pill.current.style.width = `${on.getBoundingClientRect().width}px`
    if (!placed.current) {
      placed.current = true
      pill.current.dataset['instant'] = ''
      void pill.current.offsetWidth
      delete pill.current.dataset['instant']
    }
  })
  return (
    <div className="yl-seg yl-seg--small" ref={row} role="radiogroup" aria-label={label}>
      <span className="yl-seg__pill" ref={pill} aria-hidden />
      {options.map((one) => (
        <button
          key={one.id}
          type="button"
          className="yl-seg__tab"
          data-id={one.id}
          role="radio"
          aria-checked={value === one.id}
          onClick={() => onChange(one.id)}
        >
          {one.label}
        </button>
      ))}
    </div>
  )
}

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
  const project = projectOf(workspace)
  const real = project.opened ? project : null
  return { cwd: real?.id ?? '', name: real?.name ?? null }
}

const SCOPE_NAME: Record<McpServer['scope'], string> = {
  user: 'Yours',
  project: 'Project',
  local: 'Just you here',
  plugin: 'Plugin',
  'claude.ai': 'claude.ai',
  managed: 'Your organization',
  other: '',
}

function serverState(server: McpServer) {
  switch (server.status) {
    case 'connected':
      return server.tools ? `${server.tools} tool${server.tools === 1 ? '' : 's'}` : 'Connected'
    case 'needs-auth':
      return 'Needs sign-in'
    case 'failed':
      return 'Failed'
    case 'pending':
      return 'Connecting'
    case 'disabled':
      return 'Off'
  }
}

function ServerRow({
  server,
  cwd,
  onGone,
}: {
  server: McpServer
  cwd: string
  onGone: () => void
}) {
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState<'ask' | 'busy' | null>(null)
  const [error, setError] = useState('')
  const own = server.scope === 'user' || server.scope === 'project' || server.scope === 'local'
  const high = server.status === 'failed' || server.status === 'needs-auth'
  const remove = async () => {
    setRemoving('busy')
    const done = await removeServer(cwd, server.name, server.scope as McpScope)
    if (done.ok) onGone()
    else {
      setRemoving(null)
      setError(done.error ?? 'It couldn’t be removed.')
    }
  }
  return (
    <div className="yl-set__account" data-open={open || undefined} data-flip={server.name}>
      <div className="yl-set__line">
        <button className="yl-set__row" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="yl-set__icon yl-set__status" data-status={server.status}>
            {server.status === 'failed' ? (
              <FailedIcon />
            ) : server.status === 'pending' ? (
              <RunningIcon kind="chase" />
            ) : (
              <span className="yl-set__dot" />
            )}
          </span>
          <span className="yl-set__name">{server.name}</span>
          {server.detail && <span className="yl-set__plan">{server.detail}</span>}
          {SCOPE_NAME[server.scope] && (
            <span className="yl-set__tag">{SCOPE_NAME[server.scope]}</span>
          )}
          <span className="yl-set__state" data-high={high || undefined}>
            {serverState(server)}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            {server.error && <p className="yl-set__note yl-set__note--error">{server.error}</p>}
            {server.status === 'needs-auth' && (
              <p className="yl-set__note">
                It needs you to sign in. In a terminal, run <code>claude</code>, then{' '}
                <code>/mcp</code> and pick it.
              </p>
            )}
            <p className="yl-set__note">
              {server.transport === 'stdio'
                ? `Runs ${server.detail ?? 'a command'} on this computer.`
                : server.detail
                  ? `Calls ${server.detail}.`
                  : `Set outside ${PRODUCT_NAME}.`}{' '}
              {server.scope === 'user'
                ? 'Yours, in every project.'
                : server.scope === 'project'
                  ? 'Shared with the project in its .mcp.json.'
                  : server.scope === 'local'
                    ? 'Only for you, in this project.'
                    : 'Set where it came from, so it’s changed there.'}
            </p>
            {error && <p className="yl-set__note yl-set__note--error">{error}</p>}
            {own &&
              (removing ? (
                <div className="yl-set__ask">
                  <span>Remove {server.name} from Claude Code?</span>
                  <button
                    className="yl-set__btn"
                    disabled={removing === 'busy'}
                    onClick={() => setRemoving(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    disabled={removing === 'busy'}
                    onClick={() => void remove()}
                  >
                    {removing === 'busy' && <RunningIcon kind="chase" />}
                    Remove
                  </button>
                </div>
              ) : (
                <div className="yl-set__ask">
                  <button className="yl-set__btn" onClick={() => setRemoving('ask')}>
                    Remove
                  </button>
                </div>
              ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function Connections() {
  const { cwd, name } = useFolder()
  const [servers, setServers] = useState<McpServer[] | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({
    name: '',
    transport: 'http' as 'http' | 'stdio',
    target: '',
    scope: 'user' as McpScope,
  })
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [run, setRun] = useState(0)

  useEffect(() => {
    let live = true
    setLoading(true)
    void listServers(cwd).then((answer) => {
      if (!live) return
      setServers(answer.servers)
      setError(answer.error ?? '')
      setLoading(false)
    })
    return () => {
      live = false
    }
  }, [cwd, run])

  const nameOk = /^[\w.-]{1,64}$/.test(form.name)
  const nameNote =
    form.name && !nameOk ? 'A name is letters, numbers, dots, dashes and underscores.' : ''
  const targetOk =
    form.transport === 'http' ? /^https?:\/\/\S+$/.test(form.target.trim()) : !!form.target.trim()
  const add = async () => {
    if (!nameOk || !targetOk || busy) return
    setBusy(true)
    setFormError('')
    const done = await addServer(cwd, form.name, form.scope, form.transport, form.target.trim())
    setBusy(false)
    if (!done.ok) return setFormError(done.error ?? 'It couldn’t be added.')
    setAdding(false)
    setForm({ name: '', transport: 'http', target: '', scope: 'user' })
    setRun(run + 1)
  }

  return (
    <>
      <Heading title="MCP servers">
        <button
          className="yl-tool yl-set__spin"
          aria-label="Check again"
          data-spinning={loading || undefined}
          onClick={() => setRun(run + 1)}
        >
          <RefreshIcon />
          <Tip label="Check again" end />
        </button>
      </Heading>
      <p className="yl-set__hint">
        Tools your agents can use, as Claude Code sees them
        {name ? ` in ${name}` : ''}. Yours work in every project; a project’s are shared in its
        .mcp.json.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {servers === null ? (
            <p className="yl-set__loading">
              <RunningIcon kind="chase" />
              Asking Claude Code…
            </p>
          ) : servers.length === 0 ? (
            <p className="yl-set__loading">{error || 'No MCP servers yet.'}</p>
          ) : (
            servers.map((server) => (
              <ServerRow
                key={`${server.scope}:${server.name}`}
                server={server}
                cwd={cwd}
                onGone={() => setRun(run + 1)}
              />
            ))
          )}
        </div>
        <button
          className="yl-set__add"
          aria-expanded={adding}
          onClick={() => {
            setAdding(!adding)
            setFormError('')
          }}
        >
          <span className="yl-set__icon yl-set__plus" data-open={adding || undefined}>
            <PlusIcon />
          </span>
          Add a server
        </button>
        <div className="yl-acc" data-open={adding || undefined} inert={!adding}>
          <div className="yl-acc__inner">
            <form
              className="yl-set__new-form"
              onSubmit={(e) => {
                e.preventDefault()
                void add()
              }}
            >
              <NewCard
                icon={
                  <span key={form.transport} className="yl-np__glyph-in" data-fresh="">
                    {form.transport === 'http' ? <GlobeIcon /> : <TerminalIcon />}
                  </span>
                }
                name={form.name}
                namePlaceholder="Name, like github"
                detail={form.target}
                detailPlaceholder={
                  form.transport === 'http'
                    ? 'https://mcp.example.com/mcp'
                    : 'npx -y @modelcontextprotocol/server-filesystem ~/Documents'
                }
                mono
                focus={adding}
                onName={(value) => {
                  setForm({ ...form, name: value })
                  setFormError('')
                }}
                onDetail={(value) => {
                  setForm({ ...form, target: value })
                  setFormError('')
                }}
              />
              <Note text={formError || nameNote} />
              <div className="yl-np__foot yl-set__new-foot">
                <div className="yl-set__chips">
                  <MenuChip
                    label="Kind"
                    value={form.transport}
                    width={256}
                    disabled={busy}
                    choices={[
                      {
                        id: 'http',
                        label: 'URL',
                        detail: 'A server reached over the web',
                        icon: <GlobeIcon />,
                      },
                      {
                        id: 'stdio',
                        label: 'Command',
                        detail: 'A program Claude Code starts',
                        icon: <TerminalIcon />,
                      },
                    ]}
                    onPick={(transport) => setForm({ ...form, transport })}
                  />
                  <MenuChip
                    label="Where"
                    value={form.scope}
                    width={280}
                    disabled={busy}
                    choices={[
                      {
                        id: 'user',
                        label: 'Every project',
                        detail: 'Yours, wherever you work',
                        icon: <LaptopIcon />,
                      },
                      ...(cwd
                        ? [
                            {
                              id: 'project' as const,
                              label: 'Shared here',
                              detail: `In ${name}’s .mcp.json, for everyone`,
                              icon: <FolderIcon />,
                            },
                            {
                              id: 'local' as const,
                              label: 'Just me here',
                              detail: `Only you, only in ${name}`,
                              icon: <KeyIcon />,
                            },
                          ]
                        : []),
                    ]}
                    onPick={(scope) => setForm({ ...form, scope })}
                  />
                </div>
                <button
                  type="submit"
                  className="yl-np__go"
                  data-ready={(nameOk && targetOk) || busy || undefined}
                  aria-disabled={!nameOk || !targetOk}
                  aria-busy={busy || undefined}
                >
                  {busy && <RunningIcon kind="chase" />}
                  <SwapText text={busy ? 'Adding…' : 'Add'} />
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
      <McpServers cwd={cwd} project={name} />
    </>
  )
}

function SkillRow({ skill, onGone }: { skill: Skill; onGone: () => void }) {
  const [open, setOpen] = useState(false)
  const [trashing, setTrashing] = useState(false)
  const shownPath = shortPath(skill.path)
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row yl-set__row--two"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setTrashing(false)
          }}
        >
          <span className="yl-set__icon">
            {skill.kind === 'skill' ? <ToolIcon /> : <SlashIcon />}
          </span>
          <span className="yl-set__words">
            <span className="yl-set__name">
              {skill.kind === 'command' ? `/${skill.name}` : skill.name}
            </span>
            {skill.description && <span className="yl-set__about">{skill.description}</span>}
          </span>
          <span className="yl-set__tag">{skill.where === 'project' ? 'Project' : 'Yours'}</span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note">
              {skill.kind === 'skill'
                ? 'A skill: Claude Code uses it when what you ask fits what it says it does.'
                : `A command: it runs when you type /${skill.name} in a chat.`}{' '}
              <span className="yl-set__path">{shownPath}</span>
            </p>
            {trashing ? (
              <div className="yl-set__ask">
                <span>
                  Put {skill.name} in the {TRASH}?
                </span>
                <button className="yl-set__btn" onClick={() => setTrashing(false)}>
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  onClick={() => void trashSkill(skill).then((ok) => ok && onGone())}
                >
                  Move to {TRASH}
                </button>
              </div>
            ) : (
              <div className="yl-set__ask">
                {host.available && (
                  <button className="yl-set__btn" onClick={() => revealEntry(skill.path)}>
                    {SHOW_IN}
                  </button>
                )}
                <button className="yl-set__btn" onClick={() => setTrashing(true)}>
                  Move to {TRASH}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function Skills() {
  const { cwd, name } = useFolder()
  const [skills, setSkills] = useState<Skill[] | null>(null)
  const [run, setRun] = useState(0)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({
    name: '',
    description: '',
    where: 'user' as 'user' | 'project',
  })
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<{ path?: string; error?: string } | null>(null)

  useEffect(() => {
    let live = true
    void listSkills(cwd).then((list) => live && setSkills(list))
    return () => {
      live = false
    }
  }, [cwd, run])

  const ok = !!form.name.trim() && !!form.description.trim()
  const create = async () => {
    if (!ok || busy) return
    setBusy(true)
    const done = await createSkill(cwd, form.where, form.name, form.description)
    setBusy(false)
    setMade(done)
    if (done.path) {
      setAdding(false)
      setForm({ name: '', description: '', where: 'user' })
      setRun(run + 1)
    }
  }

  const project = skills?.filter((one) => one.where === 'project') ?? []
  const yours = skills?.filter((one) => one.where === 'user') ?? []

  return (
    <>
      <Heading title="Skills and commands">
        <button className="yl-tool" aria-label="Read again" onClick={() => setRun(run + 1)}>
          <RefreshIcon />
          <Tip label="Read again" end />
        </button>
      </Heading>
      <p className="yl-set__hint">
        Skills teach Claude Code how to do something, and it uses one when it fits. Commands run
        when you type their name after /{name ? `. ${name}’s come first.` : '.'}
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {skills === null ? (
            <p className="yl-set__loading">
              <RunningIcon kind="chase" />
              Reading them…
            </p>
          ) : skills.length === 0 ? (
            <p className="yl-set__loading">None yet.</p>
          ) : (
            [...project, ...yours].map((skill) => (
              <SkillRow key={skill.path} skill={skill} onGone={() => setRun(run + 1)} />
            ))
          )}
        </div>
        {made?.path && (
          <div className="yl-set__made">
            <span>Made it. Fill in its SKILL.md to teach it what to do.</span>
            {host.available && (
              <button
                className="yl-set__btn"
                onClick={() => revealEntry(joinPath(made.path!, 'SKILL.md'))}
              >
                {SHOW_IN}
              </button>
            )}
          </div>
        )}
        <button
          className="yl-set__add"
          aria-expanded={adding}
          onClick={() => {
            setAdding(!adding)
            setMade(null)
          }}
        >
          <span className="yl-set__icon yl-set__plus" data-open={adding || undefined}>
            <PlusIcon />
          </span>
          New skill
        </button>
        <div className="yl-acc" data-open={adding || undefined} inert={!adding}>
          <div className="yl-acc__inner">
            <form
              className="yl-set__new-form"
              onSubmit={(e) => {
                e.preventDefault()
                void create()
              }}
            >
              <NewCard
                icon={<ToolIcon />}
                name={form.name}
                namePlaceholder="Name, like release-notes"
                detail={form.description}
                detailPlaceholder="What it does, and when to use it"
                focus={adding}
                onName={(value) => setForm({ ...form, name: value })}
                onDetail={(value) => setForm({ ...form, description: value })}
              />
              <Note text={made?.error ?? ''} />
              <div className="yl-np__foot yl-set__new-foot">
                <div className="yl-set__chips">
                  <MenuChip
                    label="Where"
                    value={form.where}
                    width={264}
                    disabled={busy}
                    choices={[
                      {
                        id: 'user',
                        label: 'Yours',
                        detail: 'In every project you open',
                        icon: <LaptopIcon />,
                      },
                      ...(cwd
                        ? [
                            {
                              id: 'project' as const,
                              label: `In ${name}`,
                              detail: 'In its .claude folder, for everyone',
                              icon: <FolderIcon />,
                            },
                          ]
                        : []),
                    ]}
                    onPick={(where) => setForm({ ...form, where })}
                  />
                </div>
                <button
                  type="submit"
                  className="yl-np__go"
                  data-ready={ok || busy || undefined}
                  aria-disabled={!ok}
                  aria-busy={busy || undefined}
                >
                  {busy && <RunningIcon kind="chase" />}
                  <SwapText text={busy ? 'Creating…' : 'Create'} />
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
      <SkillList cwd={cwd} project={name} />
    </>
  )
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
        </div>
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
      </div>
      {error && <p className="yl-set__hint yl-set__hint--after yl-set__hint--high">{error}</p>}
      {status && status.accounts.length > 0 && (
        <p className="yl-set__hint yl-set__hint--after">
          The sign-in is gh’s, shared with your terminal. To sign out, run{' '}
          <code>gh auth logout</code> there.
        </p>
      )}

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
const alt = (key: string) => (MAC ? `⌥⌘${key}` : `Ctrl Alt ${key}`)

function shortcutGroups(): { name: string; keys: [string, string][] }[] {
  return [
    {
      name: 'Everywhere',
      keys: [
        ['Search', mod('K')],
        ['Settings', mod(',')],
        ['Keyboard shortcuts', mod('/')],
        ['Open or close the sidebar', mod('B')],
        ['Open or close the right panel', alt('B')],
        ['Hide the chat', alt('E')],
        ['Zoom in', mod('+')],
        ['Zoom out', mod('-')],
        ['Actual size', mod('0')],
      ],
    },
    {
      name: 'Tabs',
      keys: [
        ['New tab', mod('T')],
        ['Close tab', mod('W')],
        ['Go to a tab', MAC ? '⌘1 – ⌘9' : 'Ctrl 1 – 9'],
        ['Next tab', MAC ? '⌃Tab' : 'Ctrl Tab'],
        ['Previous tab', MAC ? '⌃⇧Tab' : 'Ctrl Shift Tab'],
      ],
    },
    {
      name: 'Chat',
      keys: [
        ['Send', '↵'],
        ['New line', '⇧↵'],
        ['Your last message again, in an empty box', '↑'],
        ['Commands', '/'],
        ['Find in the chat', mod('F')],
        ['Stop the agent', `${mod('.')}  or  esc`],
      ],
    },
    {
      name: 'Right panel',
      keys: panelTools().map((tool) => [tool.label, tool.keys] as [string, string]),
    },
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

export function Settings({
  onClose,
  section: askedIn,
  run: runIn,
}: {
  onClose: () => void
  section?: SettingsSection
  run?: number
}) {
  const asked = askedIn ?? 'general'
  const run = runIn ?? 0
  const [section, setSection] = useState<SettingsSection>(asked)
  const [taken, setTaken] = useState(run)
  if (run !== taken) {
    setTaken(run)
    setSection(asked)
  }
  const page = useRef<HTMLDivElement>(null)

  useEffect(() => page.current?.focus({ preventScroll: true }), [])

  useLayoutEffect(() => {
    page.current?.closest('.nd-body')?.scrollTo({ top: 0 })
  }, [section])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // A menu or a field of its own takes Escape first.
      if (document.querySelector('.yl-dd:not([data-warm])')) return
      if ((e.target as HTMLElement | null)?.closest?.('input')) {
        ;(e.target as HTMLElement).blur()
        return
      }
      e.preventDefault()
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
              onClick={() => setSection(one.id)}
            >
              <span className="yl-set__icon">{one.icon}</span>
              {one.label}
            </button>
          ))}
        </nav>
        <div className="yl-set__content" key={section}>
          {section === 'general' && <General />}
          {section === 'appearance' && <Appearance />}
          {section === 'agents' && <Agents />}
          {section === 'models' && <Models />}
          {section === 'usage' && <Usage />}
          {section === 'connections' && <Connections />}
          {section === 'github' && <GitHub />}
          {section === 'phone' && <Phone />}
          {section === 'skills' && <Skills />}
          {section === 'browser' && <BrowserSettings />}
          {section === 'shortcuts' && <Shortcuts />}
          {section === 'about' && <About />}
        </div>
      </div>
    </div>
  )
}
