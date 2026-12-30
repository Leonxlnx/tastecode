import { Fold } from './Fold'
import { Flipping } from './Flipping'

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type UIEvent } from 'react'
import { panelKeyRows, windowKeyGroups, type KeyRow } from './appKeys'
import type { Agent, GitHubStatus } from '@yolren/contracts'
import { logoFor, refreshAgents, signIn, useAgents, useNow } from './agents'
import {
  useNotifyLevel,
  setBullets,
  setNotifyLevel,
  setWhileWorking,
  testNotification,
  useBullets,
  useWhileWorking,
  type NotifyLevel,
  type WhileWorking,
} from './chat/store'
import { setThoughtsShown, useThoughtsShown } from './chat/thoughts'
import { setVoiceMessages, useVoiceMessages } from './features/voice/setting'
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
import { MicIcon } from './features/composer/icons'
import { ArchiveSetting } from './features/sidebar/ArchiveSetting'
import { WAITING_WORDS } from './features/waiting/items'
import { WAITING_PAGE_KEYS } from './features/waiting/keys'
import { setCloseSide, useCloseSide, type CloseSide } from './features/tabs/closeSide'
import type { Choices } from './features/shortcuts/keys'
import { ShortcutsPage, type ShortcutRow } from './features/shortcuts/ShortcutsPage'

import { useLimitDisplay } from './features/usage/limitDisplay'
import { GitHubSignIn } from './GitHubSignIn'
import { host } from './host'
import { GitHubIcon, GlobeIcon, RefreshIcon, RunningIcon, ThoughtIcon, YouIcon } from './icons'
import {
  AgainIcon,
  BellIcon,
  BringIcon,
  BulletsIcon,
  TabSideIcon,
  TryIcon,
} from './settings/RowIcons'
import { settingsProjectOf, useWorkspace } from './workspace'
import { CloseIcon, ProjectIcon, PullRequestIcon } from './pages/NavIcons'
import { PRODUCT_NAME } from './product'
import { ProviderLogo } from './ProviderLogo'
import { Devices } from './settings/Devices'
import {
  GoRow,
  GoSign,
  Heading,
  Nothing,
  PageTop,
  Pick,
  SettingRow,
  Sign,
  ToolsPlace,
} from './settings/parts'
import { usePhone } from './features/phone/phone'
import { Phone } from './settings/Phone'
import { SavedPrompts } from './settings/SavedPrompts'
import { Schedules } from './settings/Schedules'
import { McpServers } from './settings/McpServers'
import { SkillList } from './settings/SkillList'
import { Usage, usageAvailable } from './settings/Usage'

import { WINDOWS } from './system'
import './styles/features/settings-sheet.css'

import { Tip } from './Tip'
import { AddAgentsTool } from './settings/AddAgents'
import { OwnAgentForm, OwnAgentPage } from './settings/OwnAgent'
import { AgentGroups } from './settings/AgentGroups'
import { AgentAccounts } from './settings/Accounts'
import { agentLine } from './settings/agent-line'
import { AgentRunRows, InstallAct } from './settings/InstallCard'
import { ModelsOf } from './settings/Models'
import { About } from './settings/About'
import { ImportChats } from './settings/ImportChats'
import { BrowserSettings } from './settings/BrowserSettings'
import { browserProfileAvailable } from './features/browser/shell'
import { Appearance } from './settings/Appearance'

import { keepAgent, keptAgent } from './features/mcp/store'
import { useOnToSignIn } from './features/agentset/setUp'
import { canSetUp, listAgent, useSetup } from './features/agentset/store'
import { showOnboardAgain } from './features/onboard/state'
import { closeInnermost } from './settings/escape'
import { FoundSettings, SettingsSearch } from './settings/SettingsSearch'
import { PageIcon } from './settings/PageIcons'
import { Slide } from './settings/Slide'
import { Looking } from './settings/Looking'

import { useFreshLimits } from './settings/limits'
import { keepSettingsScroll, settingsScrollFor } from './settings/place'

const MAC = navigator.userAgent.includes('Mac')

/** Says on a scrolled part that there is more over it (its fade: settings-sheet.css). */
const markOver = (e: UIEvent<HTMLElement>) =>
  e.currentTarget.toggleAttribute('data-over', e.currentTarget.scrollTop > 1)

/** A setting that's on or off: its name, what it does under it, a switch at the end. */
export function Toggle({
  label,
  icon,
  info,
  detail,
  on,
  onChange,
}: {
  label: string
  icon?: ReactNode
  /** What it means, in a few words under its name. */
  info?: string | undefined
  detail?: string
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      className="yl-set__toggle"
      data-big={icon ? '' : undefined}
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
    >
      {icon && <Sign>{icon}</Sign>}
      <span className="yl-set__words">
        <span className="yl-set__label">{label}</span>
        {(detail || info) && <span className="yl-set__about">{detail || info}</span>}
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
  'devices',
  'skills',
  'schedules',
  'browser',
  'shortcuts',
  'about',
] as const

export type SettingsSection = (typeof SETTINGS_SECTION_IDS)[number]

type Section = { id: SettingsSection; label: string }

/** Every page there is. */
const SECTIONS: Section[] = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'agents', label: 'Agents' },
  { id: 'models', label: 'Models' },
  { id: 'connections', label: 'Connections' },
  { id: 'skills', label: 'Skills' },
  ...(usageAvailable ? [{ id: 'usage' as const, label: 'Usage' }] : []),
  { id: 'schedules', label: 'Schedules' },
  { id: 'github', label: 'GitHub' },
  ...(browserProfileAvailable() ? [{ id: 'browser' as const, label: 'Browser' }] : []),
  ...(host.engine ? [{ id: 'devices' as const, label: 'Devices' }] : []),
  { id: 'phone', label: 'Phone' },
  ...(host.engine ? [{ id: 'import' as const, label: 'Import chats' }] : []),
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'about', label: 'About' },
]
/** The pages that are a part of another one: that one stands for them in the sidebar. An agent's
    models, connections and skills are on the agent's own page; what is set up once is behind a row
    of General. */
const PART_OF: Partial<Record<SettingsSection, SettingsSection>> = {
  models: 'agents',
  connections: 'agents',
  skills: 'agents',
  import: 'general',
  browser: 'general',
  ...(host.engine ? { phone: 'devices' } : {}),
}
const topOf = (id: SettingsSection) => PART_OF[id] ?? id
/** What the sidebar lists, and at its foot the one page that sets nothing. */
const GROUPS: { title: string; pages: SettingsSection[] }[] = [
  { title: 'Preferences', pages: ['general', 'appearance', 'shortcuts'] },
  { title: 'Workspace', pages: ['agents', 'usage', 'schedules'] },
  { title: 'Integrations', pages: ['github', host.engine ? 'devices' : 'phone'] },
]
const LAST: SettingsSection = 'about'
/** An agent's page. Its account goes by the list's own name. */
const AGENT_TABS: { id: SettingsSection; label: string }[] = [
  { id: 'agents', label: 'Account' },
  { id: 'models', label: 'Models' },
  { id: 'connections', label: 'Connections' },
  { id: 'skills', label: 'Skills' },
]
const DEVICE_TABS: { id: SettingsSection; label: string }[] = [
  { id: 'devices', label: 'Computers' },
  { id: 'phone', label: 'Phone' },
]
const labelOf = (id: SettingsSection) => SECTIONS.find((one) => one.id === id)?.label ?? ''

const NOTIFY: { id: NotifyLevel; label: string }[] = [
  { id: 'all', label: 'Every time' },
  { id: 'needs-you', label: 'Only when it needs you' },
  { id: 'off', label: 'Never' },
]

const WHILE: { id: WhileWorking; label: string }[] = [
  { id: 'queue', label: 'Wait' },
  { id: 'now', label: 'Interrupt' },
]

const CLOSE_SIDES: { id: CloseSide; label: string }[] = [
  { id: 'left', label: 'Left' },
  { id: 'right', label: 'Right' },
]

function General({ onPage }: { onPage: (id: SettingsSection) => void }) {
  const level = useNotifyLevel()
  const closeSide = useCloseSide()
  const [tested, setTested] = useState<'sent' | 'blocked' | null>(null)
  const bullets = useBullets()
  const thoughts = useThoughtsShown()
  const voice = useVoiceMessages()
  const busy = useWhileWorking()
  return (
    <>
      <Heading title="Notifications" />
      <div className="yl-set__sheet">
        <SettingRow
          icon={<BellIcon />}
          label="Notify me when a chat stops"
          info="When it’s done, needs you or hits an error"
        >
          <Pick<NotifyLevel>
            label="Notify me when a chat stops"
            value={level}
            width={230}
            options={NOTIFY}
            onChange={(next) => {
              setNotifyLevel(next)
              setTested(null)
            }}
          />
        </SettingRow>
        <Fold>
          {level !== 'off' && (
            <SettingRow
              icon={<TryIcon />}
              label="Try a notification"
              info="See what one looks like"
              detail={
                tested && (
                  <span className="yl-arrive" key={tested} role="status">
                    {tested === 'blocked'
                      ? 'Your browser blocks them.'
                      : // Windows shows notifications at the bottom right.
                        `Sent, at the ${WINDOWS ? 'bottom' : 'top'} right of your screen.${
                          MAC && host.available
                            ? ` Nothing there? Allow ${PRODUCT_NAME} in System Settings, Notifications.`
                            : ''
                        }`}
                  </span>
                )
              }
            >
              <button
                className="yl-set__btn"
                onClick={() =>
                  void testNotification().then((ok) => setTested(ok ? 'sent' : 'blocked'))
                }
              >
                Send
              </button>
            </SettingRow>
          )}
        </Fold>
      </div>

      <Heading title="Chats" />
      <div className="yl-set__sheet">
        <SettingRow
          icon={<YouIcon />}
          label="Messages while an agent works"
          info={busy === 'now' ? 'The agent gets them right away' : 'Sent when the agent is done'}
        >
          <Pick<WhileWorking>
            label="Messages while an agent works"
            value={busy}
            width={180}
            options={WHILE}
            onChange={(next) => {
              setWhileWorking(next)
            }}
          />
        </SettingRow>
        <Toggle
          icon={<BulletsIcon />}
          label="Bullet lists as you type"
          info="Start a line with a dash"
          on={bullets}
          onChange={setBullets}
        />
        <Toggle
          icon={<MicIcon />}
          label="Voice messages"
          info="A microphone in the chat box for models that can listen"
          on={voice}
          onChange={setVoiceMessages}
        />
        <Toggle
          icon={<ThoughtIcon />}
          label="Show thinking"
          info="See what an agent thinks before it answers"
          on={thoughts}
          onChange={setThoughtsShown}
        />
        <ArchiveSetting />
      </div>

      <SavedPrompts />

      <Heading title="More" />
      <div className="yl-set__sheet">
        <SettingRow
          icon={<TabSideIcon side={closeSide} />}
          label="Close button on tabs"
          info="On the left or right of a tab"
        >
          <Pick<CloseSide>
            label="Close button on tabs"
            value={closeSide}
            width={160}
            options={CLOSE_SIDES}
            onChange={setCloseSide}
          />
        </SettingRow>
        {SECTIONS.some((one) => one.id === 'import') && (
          <GoRow
            icon={<BringIcon />}
            label="Import chats"
            about="From Claude Code, Codex and other apps"
            onClick={() => onPage('import')}
          />
        )}
        {SECTIONS.some((one) => one.id === 'browser') && (
          <GoRow
            icon={<GlobeIcon />}
            label="Browser"
            about="Extensions, site permissions and data"
            onClick={() => onPage('browser')}
          />
        )}
        {canSetUp() && (
          <GoRow
            icon={<AgainIcon />}
            label="Replay onboarding"
            about="See the welcome steps again"
            onClick={showOnboardAgain}
          />
        )}
      </div>
    </>
  )
}

/** An agent in the list: who it runs as and how that stands (settings/agent-line.ts), and in a line of
    its own that there is a newer version. Pressed, its own page opens. One that isn't here is set up in
    one press, one that nobody is signed in to has its Sign in on the row. Several of these buttons
    stand under each other, so all of them are quiet: the app's colour is for the agent's own page. */
function AgentRow({
  agent,
  now,
  onOpen,
  onSetUp,
}: {
  agent: Agent
  now: number
  onOpen: () => void
  onSetUp: () => void
}) {
  const missing = agent.installed === false
  const setup = useSetup()
  const line = agentLine(agent, now, useLimitDisplay())
  const { state, signsIn } = line
  const choice = setup.roster.find((one) => one.id === agent.id)
  const about = missing
    ? (choice?.about ?? '')
    : (setup.own?.find((one) => one.id === agent.id)?.command ?? line.about)
  /** It stands here because it was asked for, and nothing goes on with it: it can go again. */
  const drops = missing && choice?.asked && !setup.runs.some((run) => run.agent === agent.id)
  const words = (
    <>
      <Sign>
        <ProviderLogo src={logoFor(agent)} />
      </Sign>
      <span className="yl-set__words">
        <span className="yl-set__label">{agent.name}</span>
        {about && (
          <span className="yl-set__about" title={about}>
            {about}
          </span>
        )}
      </span>
    </>
  )
  return (
    <div className="f-set-agent" data-flip={agent.id} data-signs-in={signsIn || undefined}>
      {missing ? (
        <div className="yl-set__option" data-big="">
          {words}
          {drops && (
            <button
              type="button"
              className="yl-tool f-agentset-drop"
              aria-label={`Take ${agent.name} off this page`}
              onClick={() => listAgent(agent.id, false)}
            >
              <CloseIcon size={14} />
            </button>
          )}
          <InstallAct agent={agent} onStart={onSetUp} />
        </div>
      ) : (
        <button
          type="button"
          className="f-set__go"
          data-big=""
          data-agent={agent.id}
          onClick={onOpen}
        >
          {words}
          {state && (
            <span className="f-set__go-end" data-high={state.high ? '' : undefined}>
              {state.text}
            </span>
          )}
          <GoSign />
        </button>
      )}
      {signsIn && (
        <button
          type="button"
          className="yl-set__btn"
          aria-label={`Sign in to ${agent.name}`}
          onClick={() => {
            signIn(agent.id, agent.active)
            onOpen()
          }}
        >
          Sign in
        </button>
      )}
      <AgentRunRows agent={agent} brief />
    </div>
  )
}

function Agents({
  onOpen,
  onSetUp,
}: {
  onOpen: (agent: string) => void
  /** An agent's install was started here: its sign-in comes next. */
  onSetUp: (agent: string) => void
}) {
  const { known, agents } = useAgents()
  const setup = useSetup()
  const now = useNow()
  const [adding, setAdding] = useState(false)
  const here = agents.filter((agent) => agent.installed !== false)
  const missing = agents.filter((agent) => agent.installed === false)
  /** What isn't installed waits behind the tool at the top (settings/AddAgents.tsx) and stands here
      only once it was asked for. With nothing installed at all, it is what there is to begin with. */
  const more =
    here.length === 0 || !canSetUp()
      ? missing
      : missing.filter(
          (agent) =>
            setup.runs.some((run) => run.agent === agent.id) ||
            setup.roster.some((one) => one.id === agent.id && one.asked),
        )
  const rows = (list: Agent[]) => (
    <Flipping of={list.map((agent) => agent.id).join(' ')} className="yl-set__sheet f-set__agents">
      {list.map((agent) => (
        <AgentRow
          key={agent.id}
          agent={agent}
          now={now}
          onOpen={() => onOpen(agent.id)}
          onSetUp={() => onSetUp(agent.id)}
        />
      ))}
    </Flipping>
  )
  return (
    <>
      <PageTop title="Agents">
        <AddAgentsTool onSetUp={onSetUp} onOwn={() => setAdding(true)} />
        <button className="yl-tool" aria-label="Read limits again" onClick={refreshAgents}>
          <RefreshIcon />
          <Tip label="Read limits again" end />
        </button>
      </PageTop>
      {host.demo && (
        <p className="yl-set__hint">These are examples. In the desktop app you connect your own.</p>
      )}
      {known ? here.length > 0 && rows(here) : <Looking />}
      {known && more.length > 0 && (
        <>
          <Heading title={here.length === 0 ? 'Set one up to begin' : 'Not installed'} />
          {rows(more)}
        </>
      )}
      <Fold>{adding && <OwnAgentForm onClose={() => setAdding(false)} />}</Fold>
      <AgentGroups />
    </>
  )
}

/** The limits are read as the agents come up, once for the list and every agent's page in it. */
function FreshLimits() {
  const { complete, agents } = useAgents()
  useFreshLimits(agents, complete, useNow())
  return null
}

/** One agent: who it runs as, its models, its connections and its skills, a tab each. */
function AgentPage({
  id,
  tab,
  onGone,
}: {
  id: string
  tab: SettingsSection
  /** It was removed here. */
  onGone: () => void
}) {
  const { known, agents } = useAgents()
  const own = useSetup().own?.find((one) => one.id === id)
  const now = useNow()
  const { cwd, name } = useFolder()
  const agent = agents.find((one) => one.id === id)
  // Not known yet, or none at all: the lists say so themselves.
  if (!agent && tab === 'connections') return <McpServers cwd={cwd} project={name} />
  if (!agent && tab === 'skills') return <SkillList cwd={cwd} />
  if (!agent)
    return known ? (
      <div className="yl-set__sheet">
        <Nothing of="agents" title="No agent is installed yet" about="Set one up under Agents." />
      </div>
    ) : (
      <Looking />
    )
  if (tab === 'models') return <ModelsOf agent={agent} />
  if (tab === 'connections') return <McpServers cwd={cwd} project={name} only={id} />
  if (tab === 'skills') return <SkillList cwd={cwd} only={id} />
  if (own) return <OwnAgentPage agent={agent} own={own} onGone={onGone} />
  return (
    <>
      <PageTop title={agent.name}>
        <button className="yl-tool" aria-label="Read limits again" onClick={refreshAgents}>
          <RefreshIcon />
          <Tip label="Read limits again" end />
        </button>
      </PageTop>
      <AgentAccounts agent={agent} now={now} />
    </>
  )
}

// TasteCode's: dev's own Settings modules (settings/McpServers.tsx, SkillList.tsx,
// ApiConnection.tsx, pr/Review.tsx) still use this and `Segments` of his earlier helpers.
export { Segments } from './Segments'
export { Heading, PageTop } from './settings/parts'

/** A form's field: its label over it, on the soft grey. */
export function Field({
  label,
  value,
  placeholder,
  onChange,
  mono,
  focus,
  type,
}: {
  label: string
  value: string
  placeholder: string
  onChange: (value: string) => void
  mono?: boolean
  focus?: boolean
  /** What the browser helps with: `date` and `time` bring their own way to pick one. */
  type?: 'text' | 'date' | 'time'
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
        type={type ?? 'text'}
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
      <PageTop title="GitHub">
        <button
          className="yl-tool"
          aria-label="Check again"
          disabled={reading}
          onClick={() => void read()}
        >
          <RefreshIcon />
          <Tip label="Check again" end />
        </button>
      </PageTop>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {/* GitHub's own tool is only worth a line while it stands in the way. */}
          {!status?.accounts.length && (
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
          )}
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
                  <div className="yl-set__line" data-big="">
                    <div className="yl-set__row" data-still="">
                      <Sign>
                        {one.active && status.avatar ? (
                          <Avatar who={one.login} src={status.avatar} size={20} />
                        ) : (
                          <GitHubIcon />
                        )}
                      </Sign>
                      <span className="yl-set__words">
                        <span className="f-set__named">
                          <span className="yl-set__name" title={one.login}>
                            {one.login}
                          </span>
                          {one.active && one.ok && status.accounts.length > 1 && (
                            <span className="yl-set__tag">In use</span>
                          )}
                        </span>
                        {one.active && status.name && (
                          <span className="yl-set__about">{status.name}</span>
                        )}
                      </span>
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
              more={!signedOutAll && status.accounts.length > 0}
              label={
                signedOutAll
                  ? 'Sign in again'
                  : status.accounts.length
                    ? 'Add account'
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
            To sign out, run <code>gh auth logout</code>.
          </p>
        )}
      </Fold>

      <Heading title="Pull requests" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            icon={<PullRequestIcon />}
            label="Show drafts"
            info="Pull requests that aren’t ready for review yet"
            on={prefs.drafts}
            onChange={(on) => setGitHubPrefs({ drafts: on })}
          />
          <Toggle
            icon={<ProjectIcon />}
            label="Only from your projects"
            info="Hides the ones of repositories you haven’t opened here"
            on={prefs.onlyOpened}
            onChange={(on) => setGitHubPrefs({ onlyOpened: on })}
          />
        </div>
      </div>
    </>
  )
}

const mod = (key: string) => (MAC ? `⌘${key}` : `Ctrl ${key}`)
const fixed = (rows: [label: string, keys: string][]): ShortcutRow[] =>
  rows.map(([label, keys]) => ({ label, keys }))
const own = (rows: KeyRow[]): ShortcutRow[] =>
  rows.map(({ id, label, keys, shell }) => ({
    id,
    label,
    keys,
    note: shell ? '(not in a Terminal)' : undefined,
  }))

function shortcutGroups(chosen: Choices): { name: string; rows: ShortcutRow[] }[] {
  return [
    ...windowKeyGroups(chosen).map((group) => ({ name: group.name, rows: own(group.rows) })),
    {
      name: 'Chat',
      rows: fixed([
        ['Send', '↵'],
        ['Send now, into the running turn', STEER_KEYS],
        ['New line', MAC ? '⇧↵' : 'Shift ↵'],
        ['Your last message again, in an empty box', '↑'],
        ['Commands', '/'],
        ['Find in the chat', mod('F')],
        ['Your previous message', STEP_KEYS.up],
        ['Your next message', STEP_KEYS.down],
        ['Go to a message', INDEX_KEYS],
        ['Stop the agent', `${mod('.')}  or  esc`],
      ]),
    },
    {
      name: 'Right panel',
      rows: own(panelKeyRows(chosen)),
    },
    { name: WAITING_WORDS.title, rows: fixed(WAITING_PAGE_KEYS) },
    {
      name: 'Files',
      rows: fixed([
        ['Go to file', mod('P')],
        ['Save', mod('S')],
        ['Ask the agent about the selection', mod('K')],
        ['Go to line', MAC ? '⌃G' : 'Ctrl G'],
        ['Find', mod('F')],
        ['Rename', 'F2'],
      ]),
    },
  ]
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

/** Tab goes round inside the pop-up. */
function keepInside(e: KeyboardEvent, sheet: HTMLElement) {
  const stops = [
    ...sheet.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex="0"]',
    ),
  ].filter(
    (one) =>
      !one.closest('[inert]') &&
      !one.matches(':disabled') &&
      one.tabIndex >= 0 &&
      one.getClientRects().length > 0,
  )
  const at = stops.indexOf(document.activeElement as HTMLElement)
  if (at >= 0 && at !== (e.shiftKey ? 0 : stops.length - 1)) return
  // A part of the page that is no stop of its own (a found row) has the browser's next one.
  if (at < 0 && document.activeElement !== sheet && sheet.contains(document.activeElement)) return
  if (at < 0 && !e.shiftKey && sheet.contains(document.activeElement)) return
  e.preventDefault()
  stops.at(e.shiftKey ? -1 : 0)?.focus()
}

const BackIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M9.6 3.6 5.2 8l4.4 4.4" />
  </svg>
)

/** The bottom edge: what is scrolled under it goes out of focus. */
const Foot = () => (
  <span className="f-set__foot" aria-hidden>
    <i />
    <i />
  </span>
)

/** The pages in the sidebar: the groups in a list that scrolls where it has to, About at its foot. */
function PageList({
  section,
  sections,
  onPick,
}: {
  /** The page that is up, or the one it is a part of. */
  section: SettingsSection
  sections: readonly Section[]
  onPick: (id: SettingsSection) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const pageOf = (id: SettingsSection) => sections.filter((one) => one.id === id)
  const groups = GROUPS.map(({ title, pages }) => ({
    title,
    pages: pages.flatMap(pageOf),
  })).filter((group) => group.pages.length > 0)
  const listed = [...groups.flatMap((group) => group.pages), ...pageOf(LAST)]
  const count = listed.length
  useLayoutEffect(() => {
    box.current
      ?.querySelector<HTMLElement>('.f-set__list [aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [section, count])
  const row = (one: Section) => (
    <button
      key={one.id}
      type="button"
      className="f-set__page"
      data-id={one.id}
      role="tab"
      aria-selected={one.id === section}
      tabIndex={one.id === section ? 0 : -1}
      title={one.label}
      onClick={() => onPick(one.id)}
    >
      <PageIcon of={one.id} />
      <span className="f-set__name">{one.label}</span>
    </button>
  )
  return (
    <div
      className="f-set__pages"
      ref={box}
      role="tablist"
      aria-label="Settings"
      aria-orientation="vertical"
      onKeyDown={(e) => {
        const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
        if (!step) return
        e.preventDefault()
        const at = listed.findIndex((one) => one.id === section)
        const next = listed[(at + step + count) % count]!
        onPick(next.id)
        box.current?.querySelector<HTMLElement>(`[data-id='${next.id}']`)?.focus()
      }}
    >
      <div className="f-set__list" role="presentation" onScroll={markOver}>
        {groups.map((group) => (
          <div className="f-set__group" key={group.title} role="presentation">
            <span className="f-set__group-name" aria-hidden>
              {group.title}
            </span>
            {group.pages.map(row)}
          </div>
        ))}
      </div>
      <div className="f-set__last" role="presentation">
        {pageOf(LAST).map(row)}
      </div>
    </div>
  )
}

/** The parts of one page, over it: an agent's, or the devices'. */
function Tabs({
  tabs,
  value,
  onPick,
}: {
  tabs: { id: SettingsSection; label: string }[]
  value: SettingsSection
  onPick: (id: SettingsSection) => void
}) {
  const at = tabs.findIndex((one) => one.id === value)
  return (
    <div
      className="f-set__tabs"
      role="tablist"
      aria-label="Parts of this page"
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        e.preventDefault()
        const next = (at + step + tabs.length) % tabs.length
        onPick(tabs[next]!.id)
        e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
      }}
    >
      {tabs.map((one) => (
        <button
          key={one.id}
          type="button"
          className="f-set__tab"
          role="tab"
          aria-selected={one.id === value}
          tabIndex={one.id === value ? 0 : -1}
          onClick={() => onPick(one.id)}
        >
          {one.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Settings: a pop-up over the window (pages/NewDesign.tsx puts it there), made as the window itself
 * is: a sidebar on the ground with every page in it, the open page on a card beside it. While the
 * field at the sidebar's top holds words, what they find stands in the pages' place.
 */
export function Settings({
  onClose,
  section: askedIn,
  run: runIn,
  onSection,
  closing = false,
}: {
  onClose: () => void
  section?: SettingsSection
  run?: number
  /** TasteCode's: the section the user picked here, for the shell to keep while the app runs. */
  onSection?: (section: SettingsSection) => void
  /** On its way out: still drawn, no longer to be used. */
  closing?: boolean
}) {
  const asked = askedIn ?? 'general'
  const run = runIn ?? 0
  const [section, setSection] = useState<SettingsSection>(asked)
  /** The agent whose page is up; none while the list of them is. */
  const [agentAt, setAgentAt] = useState<string | null>(null)
  const [taken, setTaken] = useState(run)
  const [query, setQuery] = useState('')
  if (run !== taken) {
    setTaken(run)
    setSection(asked)
    setAgentAt(null)
    setQuery('')
  }
  // A build without phone access has no page about it.
  const phone = usePhone()
  const sections =
    phone.known && !phone.available ? SECTIONS.filter((one) => one.id !== 'phone') : SECTIONS
  const { agents } = useAgents()
  const top = topOf(section)
  // Its models, connections and skills are asked for without saying whose: the last agent's looked at,
  // else the first there is.
  const agentPage =
    top !== 'agents'
      ? null
      : (agentAt ??
        (section === 'agents'
          ? null
          : (agents.find((one) => one.id === keptAgent() && one.installed !== false)?.id ??
            agents.find((one) => one.installed !== false)?.id ??
            '')))
  const pageAgent = agents.find((one) => one.id === agentPage)
  /** Where the page was that a page behind one of its rows was opened from. */
  const leftAt = useRef<{ shown: string; top: number } | null>(null)
  const go = (id: SettingsSection, agent: string | null) => {
    if (back === null) leftAt.current = { shown, top: body.current?.scrollTop ?? 0 }
    setAgentAt(agent)
    if (agent) keepAgent(agent)
    setSection(id)
    onSection?.(id)
  }
  const pick = (id: SettingsSection) => go(id, null)
  const setUp = useOnToSignIn(top === 'agents' && !closing, useSetup().roster, (agent) => {
    // On to its own page, where a sign-in says what to do; not away from another agent's.
    if (section === 'agents' && agentAt === null) go('agents', agent)
  })
  const tabs =
    agentPage !== null
      ? AGENT_TABS
      : top === 'devices' && sections.some((one) => one.id === 'phone')
        ? DEVICE_TABS
        : null
  /** What the page is called, and the one it goes back to. */
  const back = agentPage !== null || (top !== section && !tabs) ? top : null
  const title = pageAgent?.name ?? labelOf(tabs ? top : section)
  /** What is drawn: another agent's page is another one. */
  const shown = `${section} ${agentPage ?? ''}`
  const sheet = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const endSearch = () => {
    setQuery('')
    sheet.current?.focus({ preventScroll: true })
  }

  useEffect(() => sheet.current?.focus({ preventScroll: true }), [])

  const finding = query.trim() !== ''

  // TasteCode's: when it comes back, it is put back where it was scrolled (settings/place.ts);
  // another section starts at its top.
  const place = useRef({ section, run })
  place.current = { section, run }
  const puttingBack = useRef<(() => void) | null>(null)
  const drawn = useRef<string | null>(null)
  /** The page was gone back to: it is found where it was left. */
  const cameBack = useRef(false)
  useLayoutEffect(() => {
    const box = body.current
    if (!box) return
    puttingBack.current?.()
    // Coming back runs this again for the section it left; only another one starts at its top.
    const top =
      drawn.current === null || drawn.current === shown
        ? settingsScrollFor(section, run)
        : cameBack.current && leftAt.current?.shown === shown
          ? leftAt.current.top
          : 0
    cameBack.current = false
    drawn.current = shown
    if (top <= 0) box.scrollTo({ top: 0 })
    else {
      let stop = () => {}
      puttingBack.current = () => stop()
      stop = putBack(box, top, () => (puttingBack.current = null))
    }
    return () => {
      // Read before it is hidden: hidden, it has no height left to be scrolled in.
      if (!puttingBack.current) keepSettingsScroll(section, place.current.run, box.scrollTop)
    }
  }, [section, shown])
  useEffect(() => {
    const box = body.current
    if (!box) return
    const keep = () => {
      if (!puttingBack.current)
        keepSettingsScroll(place.current.section, place.current.run, box.scrollTop)
    }
    box.addEventListener('scroll', keep, { passive: true })
    return () => {
      box.removeEventListener('scroll', keep)
      puttingBack.current?.()
    }
  }, [])

  useEffect(() => {
    if (closing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      // A menu, the search or a dialog over it has the keys first.
      if (document.querySelector(OPEN_MENU)) return
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (sheet.current) keepInside(e, sheet.current)
        return
      }
      const field = (e.target as HTMLElement | null)?.closest?.(
        'input, textarea, select, [contenteditable]',
      )
      if (e.key !== 'Escape') {
        // Any word typed is looked for, as in Search; ⌘F and Ctrl+F start it as well.
        const find = (MAC ? e.metaKey : e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f'
        const word = !e.metaKey && !e.ctrlKey && !e.altKey && /^[\p{L}\p{N}]$/u.test(e.key)
        if (find) e.preventDefault()
        // The letter that started it is typed into the field that has the focus by then.
        if ((find || word) && !field) search.current?.focus({ preventScroll: true })
        return
      }
      if (field) {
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
  }, [onClose, closing])

  return (
    <>
      <div
        className="yl-pal__scrim f-set__scrim"
        data-closing={closing || undefined}
        aria-hidden
        onMouseDown={(e) => {
          e.preventDefault()
          onClose()
        }}
      />
      <div
        className="f-set"
        ref={sheet}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        data-closing={closing || undefined}
        inert={closing}
      >
        <div className="f-set__side" ref={side}>
          <SettingsSearch
            field={search}
            query={query}
            sections={sections}
            results={side}
            onQuery={setQuery}
            onGo={(id) => {
              endSearch()
              pick(id)
            }}
            onEnd={endSearch}
          />
          {finding ? (
            <div className="f-set__list" key="found" onScroll={markOver}>
              <FoundSettings
                query={query}
                sections={sections}
                pictureOf={(id) => <PageIcon of={id} />}
                onGo={(id) => {
                  endSearch()
                  pick(id)
                }}
              />
            </div>
          ) : (
            <PageList section={top} sections={sections} onPick={pick} />
          )}
          <Foot />
        </div>
        <div className="f-set__main" role="tabpanel" aria-label={title}>
          {top === 'agents' && <FreshLimits />}
          {/* A page behind a row comes in from the side, over the one the row is on. */}
          <Slide group={top} at={back ? 1 : 0}>
            <div className="f-set__whole">
              <header className="f-set__head" data-back={back ? '' : undefined}>
                {back && (
                  <button
                    type="button"
                    className="yl-tool f-set__back"
                    aria-label={`Back to ${labelOf(back)}`}
                    onClick={() => {
                      cameBack.current = true
                      pick(back)
                    }}
                  >
                    <BackIcon />
                  </button>
                )}
                {pageAgent && (
                  <Sign>
                    <ProviderLogo src={logoFor(pageAgent)} />
                  </Sign>
                )}
                <span className="f-set__title" key={title} aria-hidden>
                  {title}
                </span>
                <span className="f-set__tools" key={`${section}-tools`} ref={setTools} />
              </header>
              {tabs && <Tabs tabs={tabs} value={section} onPick={(id) => go(id, agentPage)} />}
              {/* The tabs' pages stand beside each other. */}
              <Slide
                group={`${top} ${agentPage ?? ''} ${tabs ? 'tabs' : section}`}
                at={tabs?.findIndex((one) => one.id === section) ?? 0}
              >
                <ToolsPlace value={tools}>
                  <div className="f-set__body yl-set" ref={body} onScroll={markOver}>
                    <div className="yl-set__content" key={shown} data-section={section}>
                      {agentPage !== null ? (
                        <AgentPage id={agentPage} tab={section} onGone={() => pick('agents')} />
                      ) : (
                        <>
                          {section === 'general' && <General onPage={pick} />}
                          {section === 'appearance' && <Appearance />}
                          {section === 'agents' && (
                            <Agents onOpen={(agent) => go('agents', agent)} onSetUp={setUp} />
                          )}
                          {section === 'import' && <ImportChats />}
                          {section === 'usage' && <Usage />}
                          {section === 'github' && <GitHub />}
                          {section === 'phone' && <Phone />}
                          {section === 'devices' && <Devices />}
                          {section === 'schedules' && <Schedules />}
                          {section === 'browser' && <BrowserSettings onLeave={onClose} />}
                          {section === 'shortcuts' && <ShortcutsPage groups={shortcutGroups} />}
                          {section === 'about' && <About />}
                        </>
                      )}
                    </div>
                  </div>
                </ToolsPlace>
              </Slide>
            </div>
          </Slide>
          <button
            type="button"
            className="yl-tool f-set__close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
            <Tip label="Close" keys="esc" end />
          </button>
          <Foot />
        </div>
      </div>
    </>
  )
}
