/**
 * Settings › Agents: what each agent is and can. The list says which are on, their version and what goes
 * on with it; an agent's own page has its update, its models, connections and skills. Who is signed in
 * is on Settings › Accounts, one press away from both. An agent switched off is offered nowhere for a
 * new chat; the chats it has stay.
 */
import { useState, type ReactNode } from 'react'
import type { Agent, AgentChoice, AgentsSetup } from '@yolren/contracts'
import { logoFor, shortNameOf, useAgents } from '../agents'
import { canSetUp, checkUpdates, listAgent, useSetup } from '../features/agentset/store'
import { Flipping } from '../Flipping'
import { Fold } from '../Fold'
import { host } from '../host'
import { InfoIcon, PowerIcon, ProfileIcon } from '../icons'
import { CloseIcon } from '../pages/NavIcons'
import { ProviderLogo } from '../ProviderLogo'
import { Toggle } from '../Settings'
import { AddAgentsTool } from './AddAgents'
import { AgentGroups } from './AgentGroups'
import { AgentUpdates } from './AgentUpdates'
import { AgentRunRows, InstallAct, markOf, runOf, type Run } from './InstallCard'
import { Looking } from './Looking'
import { OwnAgentForm, OwnAgentPage } from './OwnAgent'
import { GoRow, GoSign, Heading, PageTop, SettingRow, Sign } from './parts'
import { checkFailed, needsSignIn } from './problem'
import { EffortIcon } from './RowIcons'
import '../styles/features/agentset.css'
import '../styles/features/accounts.css'

/** "2.1.358" of "2.1.358 (Claude Code)" and "codex-cli 0.144.1". */
export const versionOf = (agent: Agent) =>
  agent.version ? (/\d+(?:\.\d+)+\S*/.exec(agent.version)?.[0] ?? agent.version) : ''

/** Whether nobody is signed in to it: it can't take a chat until then. */
const signedOut = (agent: Agent) =>
  !!agent.login &&
  agent.accounts.length > 0 &&
  agent.accounts.every((account) => needsSignIn(account) && !account.signingIn)

/** What goes on with an agent's program, in the line under its name: only marked where there is a newer
    one, since that is taken over the list. */
function RunWords({ run, version }: { run: Run; version: string }) {
  const newer = run.phase === 'update'
  return (
    <span className="yl-set__about f-agent__run" data-phase={run.phase} role="status">
      {newer && version && <span>{version}</span>}
      {markOf(run.phase)}
      <span title={run.line ?? run.have}>
        {newer ? run.words.replace(/^Version /, '') : run.words}
        {!newer && run.phase !== 'done' && run.line && <code>{run.line}</code>}
      </span>
    </span>
  )
}

/**
 * An agent in the list. Every row is one height and has its switch and its arrow in one place; what is
 * to be done about it now stands before them. Pressed, the agent's own page opens.
 */
function AgentRow({
  id,
  name,
  agent,
  choice,
  onOpen,
  onAccounts,
  onSetUp,
}: {
  id: string
  name: string
  /** None for one that is switched off. */
  agent: Agent | undefined
  choice: AgentChoice | undefined
  onOpen: () => void
  onAccounts: () => void
  onSetUp: () => void
}) {
  const setup = useSetup()
  const missing = agent ? agent.installed === false : false
  const run = agent ? runOf(agent, setup) : null
  const own = setup.own?.find((one) => one.id === id)
  const version = agent ? versionOf(agent) : ''
  const failed = agent?.accounts.length ? agent.accounts.every(checkFailed) : false
  const about = own
    ? own.command
    : missing
      ? (choice?.about ?? 'Not installed')
      : !agent
        ? 'Off'
        : version || (agent.installed === null ? 'Looking for it' : (choice?.about ?? 'Installed'))
  /** It stands here because it was asked for, and nothing goes on with it: it can go again. */
  const drops = missing && choice?.asked && !run
  const busy = run?.phase === 'running' || run?.phase === 'waiting'
  // The newest version is taken over the list, and stopped there; here it is only marked.
  const overList =
    run?.phase === 'update' ||
    (busy && setup.runs.some((one) => one.agent === id && one.kind === 'update'))
  const acts = run && !overList ? run.acts.filter((act) => act.label !== 'OK') : []
  const dismiss = run?.acts.find((act) => act.label === 'OK')
  const words = (
    <>
      <Sign>
        <ProviderLogo
          src={logoFor(agent ?? { id, ...(choice?.logo ? { logo: choice.logo } : {}) })}
        />
      </Sign>
      <span className="yl-set__words">
        <span className="yl-set__label">{name}</span>
        {run ? (
          <RunWords run={run} version={version} />
        ) : (
          <span className="yl-set__about" data-mono={own ? '' : undefined} title={about}>
            {about}
          </span>
        )}
      </span>
    </>
  )
  const canOpen = !!agent && !missing
  return (
    <div
      className="f-set-agent f-agent"
      data-flip={id}
      data-agent={id}
      data-off={agent ? undefined : ''}
    >
      {canOpen ? (
        <button type="button" className="f-set__go" data-big="" onClick={onOpen}>
          {words}
        </button>
      ) : (
        <div className="f-set__go" data-big="">
          {words}
        </div>
      )}
      <span className="f-agent__end">
        {canOpen && !busy && acts.length === 0 && (signedOut(agent) || failed) && (
          <button
            type="button"
            className="yl-set__btn"
            aria-label={failed ? `See the accounts of ${name}` : `Sign in to ${name}`}
            onClick={onAccounts}
          >
            {failed ? 'See why' : 'Sign in'}
          </button>
        )}
        {(drops || dismiss) && (
          <button
            type="button"
            className="yl-tool f-agentset-drop"
            aria-label={drops ? `Take ${name} off this page` : `OK: ${name}`}
            onClick={dismiss ? dismiss.run : () => listAgent(id, false)}
          >
            <CloseIcon size={14} />
          </button>
        )}
        {acts.map((act) => (
          <button
            key={act.label}
            type="button"
            className="yl-set__btn"
            aria-label={`${act.label}: ${name}`}
            onClick={act.run}
          >
            {act.label}
          </button>
        ))}
        {missing && agent && <InstallAct agent={agent} onStart={onSetUp} />}
        {!missing && choice && canSetUp() && (
          <button
            type="button"
            className="f-agent__switch"
            role="switch"
            aria-checked={choice.added}
            aria-label={`Use ${name}`}
            title={choice.added ? 'Offered for new chats' : 'Not offered for new chats'}
            onClick={() => listAgent(id, !choice.added)}
          >
            <span className="yl-switch" data-on={choice.added ? '' : undefined} aria-hidden />
          </button>
        )}
        {!missing && <span className="f-agent__go">{canOpen && <GoSign />}</span>}
      </span>
    </div>
  )
}

export function AgentsPage({
  onOpen,
  onAccounts,
  onSetUp,
}: {
  onOpen: (agent: string) => void
  /** Opens Settings › Accounts at an agent's. */
  onAccounts: (agent: string) => void
  /** An agent's install was started here: its sign-in comes next. */
  onSetUp: (agent: string) => void
}) {
  const { known, agents } = useAgents()
  const setup = useSetup()
  const [adding, setAdding] = useState(false)
  const here = agents.filter((agent) => agent.installed !== false)
  const missing = agents.filter((agent) => agent.installed === false)
  /** What is on this computer and switched off, under the ones that are on. */
  const off = setup.roster.filter(
    (one) => !one.added && one.installed === true && !agents.some((agent) => agent.id === one.id),
  )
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
  const row = (id: string, name: string, agent?: Agent) => (
    <AgentRow
      key={id}
      id={id}
      name={name}
      agent={agent}
      choice={setup.roster.find((one) => one.id === id)}
      onOpen={() => onOpen(id)}
      onAccounts={() => onAccounts(id)}
      onSetUp={() => onSetUp(id)}
    />
  )
  const list = (ids: string[], rows: ReactNode) => (
    <Flipping of={ids.join(' ')} className="yl-set__sheet f-set__agents f-agents">
      {rows}
    </Flipping>
  )
  return (
    <>
      <PageTop title="Agents">
        <AddAgentsTool onSetUp={onSetUp} onOwn={() => setAdding(true)} />
      </PageTop>
      {host.demo && (
        <p className="yl-set__hint">These are examples. In the desktop app you connect your own.</p>
      )}
      <AgentUpdates />
      {known ? (
        here.length + off.length > 0 &&
        list(
          [...here, ...off].map((one) => one.id),
          [
            ...here.map((agent) => row(agent.id, agent.name, agent)),
            ...off.map((one) => row(one.id, one.name)),
          ],
        )
      ) : (
        <Looking />
      )}
      {known && more.length > 0 && (
        <>
          <Heading title={here.length === 0 ? 'Set one up to begin' : 'Not installed'} />
          {list(
            more.map((agent) => agent.id),
            more.map((agent) => row(agent.id, agent.name, agent)),
          )}
        </>
      )}
      <Fold>{adding && <OwnAgentForm onClose={() => setAdding(false)} />}</Fold>
      <AgentGroups />
    </>
  )
}

/** Whose accounts an agent runs as, in a few words. */
function accountWords(agent: Agent): string {
  const known = agent.accounts.filter((account) => account.signedIn)
  if (known.length === 0) return signedOut(agent) ? 'Nobody is signed in' : 'Who it runs as'
  const names = known.map((account) => shortNameOf(agent, account))
  return names.length > 3
    ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
    : names.join(', ')
}

/** Which version is here, and whether there is a newer one. */
function VersionRow({
  agent,
  version,
  about,
}: {
  agent: Agent
  version: string
  about: string | undefined
}) {
  const setup = useSetup()
  /** The state it was asked in: any later one has the answer. Without a network there is none to
      wait for. */
  const [asked, setAsked] = useState<AgentsSetup | 'offline' | null>(null)
  const looking = asked === setup
  return (
    <SettingRow
      icon={<InfoIcon size={16} />}
      label={`Version ${version}`}
      info={about}
      detail={
        asked && (
          <span role="status">
            {looking
              ? 'Looking for a newer one'
              : asked === 'offline'
                ? 'No internet connection'
                : 'No newer one found'}
          </span>
        )
      }
    >
      {canSetUp() && setup.known && (
        <button
          type="button"
          className="yl-set__btn"
          aria-label={`Look for an update of ${agent.name}`}
          disabled={looking}
          onClick={() => {
            if (navigator.onLine === false) return setAsked('offline')
            setAsked(setup)
            checkUpdates()
          }}
        >
          Look for an update
        </button>
      )}
    </SettingRow>
  )
}

/** One agent's own page: its program and whether it is used, then the ways on. */
export function AgentOverview({
  agent,
  onAccounts,
  onNewChats,
  onGone,
}: {
  agent: Agent
  onAccounts: () => void
  /** Opens what every new chat starts on. */
  onNewChats: () => void
  /** It was removed or switched off here. */
  onGone: () => void
}) {
  const setup = useSetup()
  const own = setup.own?.find((one) => one.id === agent.id)
  const choice = setup.roster.find((one) => one.id === agent.id)
  const run = runOf(agent, setup)
  const version = versionOf(agent)
  if (agent.installed === false)
    return (
      <div className="yl-set__sheet">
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
  return (
    <>
      <PageTop title={agent.name} />
      {agent.problem && <p className="yl-set__hint yl-set__hint--high">{agent.problem}</p>}
      <div className="yl-set__sheet">
        {run ? (
          <AgentRunRows agent={agent} />
        ) : (
          version && <VersionRow agent={agent} version={version} about={choice?.about} />
        )}
        {choice && canSetUp() && !own && (
          <Toggle
            icon={<PowerIcon size={16} />}
            label={`Use ${agent.name}`}
            info="Offered for new chats. Switched off, its chats stay"
            on={choice.added}
            onChange={(on) => {
              listAgent(agent.id, on)
              if (!on) onGone()
            }}
          />
        )}
        {!own && agent.accounts.length > 0 && (
          <GoRow
            icon={<ProfileIcon />}
            label={agent.accounts.length > 1 ? `${agent.accounts.length} accounts` : 'Account'}
            about={accountWords(agent)}
            onClick={onAccounts}
          />
        )}
        <GoRow
          icon={<EffortIcon />}
          label="Model, effort and permissions"
          about="What every new chat starts on"
          onClick={onNewChats}
        />
      </div>
      {own && <OwnAgentPage agent={agent} own={own} onGone={onGone} />}
    </>
  )
}
