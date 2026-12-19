/**
 * What each of the first start's four steps says and offers (Onboarding.tsx draws them in
 * either shell): the welcome, the agents found on this computer, the chats other agents saved
 * here, and the first project. Nothing here starts a sign-in, an install, an import or a clone
 * by itself: each starts only from its own button.
 */
import { lazy, Suspense, useState, type CSSProperties, type ReactNode } from 'react'
import type { Agent, AgentChoice } from '@yolren/contracts'
import { nameOf, logoFor, signIn, useAgents } from '../../agents'
import { pickFolder } from '../../host'
import { RunningIcon } from '../../icons'
import {
  ChevronIcon,
  CloneIcon,
  FolderOpenIcon,
  NewProjectIcon,
  ProjectIcon,
} from '../../pages/NavIcons'
import { NO_FOLDER } from '../../places'
import { PRODUCT_NAME } from '../../product'
import { openNewProject, useNewProject } from '../../projectDialog'
import { ProviderLogo } from '../../ProviderLogo'
import { addFolder, chooseProject, useWorkspace } from '../../workspace'
import { plainProblem } from '../../settings/problem'
import logo from '../../assets/logo.png'
import { installAgent, listAgent, useSetup } from '../agentset/store'
import { offerOf, useImports } from '../imports/imports'
import { ImportPicker, type PickerActions } from '../imports/ImportPicker'
import { answerImportOffer } from '../imports/ImportOffer'
import type { Step } from './state'

const SignInScreen = lazy(() => import('../../settings/SignInScreen'))

export type StepAction = { label: string; run: () => void; disabled?: boolean; aria?: string }

export type StepView = {
  title: string
  lead?: string
  body?: ReactNode
  /** What Enter does; none while there is nothing to go on with yet. */
  primary?: StepAction
  /** The quiet way past the step, beside the main action. */
  skip?: StepAction
  /** A quiet line beside the actions (the picker's running total). */
  note?: string
  /** Drawn as the welcome: centred, the mark and what the app does. */
  hero?: boolean
}

export type StepMoves = {
  /** The next step (after the last: finished). */
  next: () => void
  /** The whole flow skipped. */
  skipAll: () => void
  /** Finished, with New chat up. */
  finish: () => void
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

const POINTS: { title: string; text: string }[] = [
  {
    title: 'Your agents, side by side',
    text: 'Claude Code, Codex and more, each on its own account.',
  },
  { title: 'Your chats come along', text: 'Bring in what you already have, only what you choose.' },
  {
    title: 'Your projects, in reach',
    text: 'Every chat works in a folder, with its changes in view.',
  },
]

function welcomeView(moves: StepMoves): StepView {
  return {
    hero: true,
    title: PRODUCT_NAME,
    lead: 'A calm place to work with coding agents.',
    body: (
      <div className="f-onboard__hero">
        <ul className="f-onboard__points">
          {POINTS.map((one, at) => (
            <li
              key={one.title}
              className="f-onboard__point"
              style={{ '--at': at } as CSSProperties}
            >
              <span className="f-onboard__point-title">{one.title}</span>
              <span className="f-onboard__point-text">{one.text}</span>
            </li>
          ))}
        </ul>
      </div>
    ),
    primary: { label: 'Get started', run: moves.next },
    skip: { label: 'Skip setup', run: moves.skipAll },
  }
}

/** The app's mark above the welcome's name. */
export function WelcomeMark() {
  return <img className="f-onboard__mark" src={logo} alt="" draggable={false} />
}

type RowState = { text: string; act?: StepAction; install?: string }

/** What an agent's row says, and the one thing to do with it, as Settings › Agents says it. */
export function rowState(
  choice: AgentChoice,
  agent: Agent | undefined,
  running: boolean,
): RowState {
  if (running) return { text: 'Installing…' }
  if (choice.installed === null) return { text: 'Looking for it' }
  if (!choice.installed) {
    if (choice.canInstall)
      return {
        text: 'Not installed',
        act: { label: 'Install', run: () => installAgent(choice.id) },
      }
    const how = agent?.install?.command ?? agent?.install?.url
    return how ? { text: 'Not installed', install: how } : { text: 'Not installed' }
  }
  if (!choice.added || !agent)
    return { text: 'Installed', act: { label: 'Add', run: () => listAgent(choice.id, true) } }
  const account = agent.accounts.find((one) => one.id === agent.active)
  if (account?.problem && !account.signingIn) return { text: plainProblem(account.problem) }
  if (account?.signingIn)
    return { text: account.signingIn === 'browser' ? 'Waiting for your browser' : 'Signing in' }
  if (account?.signedIn) return { text: `Signed in · ${nameOf(agent, account)}` }
  if (account?.signedIn === false && agent.login)
    return {
      text: 'Signed out',
      act: { label: 'Sign in', run: () => signIn(agent.id, account.id) },
    }
  if (account?.signedIn === null && !account.problem) return { text: 'Checking' }
  return { text: 'Installed' }
}

function AgentRow({
  choice,
  agent,
  running,
}: {
  choice: AgentChoice
  agent?: Agent
  running: boolean
}) {
  const state = rowState(choice, agent, running)
  const account = agent?.accounts.find((one) => one.id === agent.active)
  return (
    <div className="f-onboard__agent">
      <div className="f-onboard__row">
        <span className="yl-set__icon">
          <ProviderLogo
            src={logoFor({ id: choice.id, ...(choice.logo ? { logo: choice.logo } : {}) })}
          />
        </span>
        <span className="yl-set__words">
          <span className="yl-set__label">{choice.name}</span>
          <span className="yl-set__about">{state.text}</span>
        </span>
        {running && <RunningIcon kind="chase" />}
        {state.act && (
          <button className="yl-set__btn" onClick={state.act.run}>
            {state.act.label}
          </button>
        )}
      </div>
      {state.install && (
        <p className="f-onboard__install">
          Install it in a terminal, then come back: <code>{state.install}</code>
        </p>
      )}
      {agent && account?.signingIn && account.signInTerminal && (
        <Suspense fallback={null}>
          <SignInScreen agent={agent.id} account={account.id} terminal={account.signInTerminal} />
        </Suspense>
      )}
    </div>
  )
}

const signedIn = (agent: Agent | undefined) => !!agent?.accounts.some((account) => account.signedIn)

function AgentList() {
  const setup = useSetup()
  const { agents } = useAgents()
  const [more, setMore] = useState(false)
  if (!setup.known)
    return (
      <p className="f-onboard__looking" role="status">
        <RunningIcon kind="chase" /> Looking…
      </p>
    )
  const agentOf = (choice: AgentChoice) => agents.find((one) => one.id === choice.id)
  const runningOf = (choice: AgentChoice) =>
    setup.runs.some((run) => run.agent === choice.id && run.phase === 'running')
  const own = setup.roster.filter((choice) => !choice.through)
  const through = setup.roster.filter((choice) => choice.through)
  const shown = through.filter((choice) => signedIn(agentOf(choice)))
  const folded = through.filter((choice) => !signedIn(agentOf(choice)))
  const row = (choice: AgentChoice) => (
    <AgentRow key={choice.id} choice={choice} agent={agentOf(choice)} running={runningOf(choice)} />
  )
  return (
    <div className="f-onboard__list">
      {own.map(row)}
      {shown.map(row)}
      {folded.length > 0 && (
        <>
          <button
            className="f-onboard__row f-onboard__fold"
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            <span className="yl-set__icon">
              <ChevronIcon size={12} />
            </span>
            <span className="yl-set__words">
              <span className="yl-set__label">More agents</span>
              <span className="yl-set__about">{plural(folded.length, 'agent')} through ACP</span>
            </span>
          </button>
          <div className="yl-acc" data-open={more ? '' : undefined} inert={!more}>
            <div className="yl-acc__inner">{folded.map(row)}</div>
          </div>
        </>
      )}
    </div>
  )
}

/** `none`: the look is done and no agent of the roster is on this computer, so the list is
    only what could be installed; "Found on this computer" would not be true. */
function agentsView(moves: StepMoves, none: boolean): StepView {
  return {
    title: 'Your agents',
    lead: none ? 'None found on this computer yet. Install one below.' : 'Found on this computer.',
    body: <AgentList />,
    primary: { label: 'Continue', run: moves.next },
    skip: { label: 'Skip', aria: 'Skip this step', run: moves.next },
  }
}

function useChatsView(moves: StepMoves): StepView {
  const imports = useImports()
  const [actions, setActions] = useState<PickerActions | null>(null)
  const offer = offerOf(imports)
  const looking = !imports.known || imports.scanning
  const title = 'Bring your chats along'
  const leave = () => {
    answerImportOffer()
    moves.next()
  }
  const skip: StepAction = { label: 'Not now', aria: 'Skip this step', run: leave }
  if (looking && !actions)
    return {
      title,
      lead: 'Looking for chats other agents saved on this computer.',
      body: (
        <p className="f-onboard__looking" role="status">
          <RunningIcon kind="chase" /> Looking…
        </p>
      ),
      skip,
    }
  if (offer.total === 0 && !actions?.done && imports.job?.state !== 'running')
    return {
      title,
      lead: 'No chats from other agents on this computer.',
      primary: { label: 'Continue', run: leave },
    }
  const done = !!actions?.done
  return {
    title,
    body: (
      <ImportPicker
        listHeight={300}
        onActions={setActions}
        onFinished={() => answerImportOffer()}
      />
    ),
    primary: done
      ? { label: 'Continue', run: leave }
      : actions
        ? { label: actions.label, run: actions.bring, disabled: actions.disabled }
        : undefined,
    ...(done ? {} : { skip }),
  }
}

/** The five most recent folders the brought-in chats came from that are still there. */
export function recentFolders(imports: ReturnType<typeof useImports>, limit = 5) {
  const folders = new Map(imports.folders.map((folder) => [folder.path, folder]))
  const seen = new Set<string>()
  const list = []
  for (const chat of [...imports.chats].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (!chat.imported || seen.has(chat.folder)) continue
    seen.add(chat.folder)
    const folder = folders.get(chat.folder)
    if (!folder || folder.missing) continue
    list.push(folder)
    if (list.length === limit) break
  }
  return list
}

function useProjectView(moves: StepMoves): StepView {
  const imports = useImports()
  const workspace = useWorkspace()
  const dialog = useNewProject()
  const [picked, setPicked] = useState<{ id: string; label: string } | null>(null)
  const [waiting, setWaiting] = useState<{ before: string; kind: string } | null>(null)
  if (waiting && !dialog.open) {
    setWaiting(null)
    if (workspace.project !== waiting.before && workspace.project !== NO_FOLDER.id)
      setPicked({
        id: waiting.kind,
        label: workspace.project.split(/[\\/]/).filter(Boolean).at(-1) ?? 'project',
      })
  }
  const recent = recentFolders(imports)
  const viaDialog = (kind: 'empty' | 'clone') => {
    setWaiting({ before: workspace.project, kind })
    openNewProject(kind)
  }
  const rows: { id: string; label: string; detail: string; icon: ReactNode; run: () => void }[] = [
    {
      id: 'folder',
      label: 'Open a folder',
      detail: 'One already on this computer',
      icon: <FolderOpenIcon />,
      run: () =>
        void pickFolder().then(async (path) => {
          if (!path) return
          await addFolder(path)
          setPicked({ id: 'folder', label: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path })
        }),
    },
    {
      id: 'empty',
      label: 'New empty folder',
      detail: 'A fresh folder, ready for code',
      icon: <NewProjectIcon />,
      run: () => viaDialog('empty'),
    },
    {
      id: 'clone',
      label: 'Clone a repository',
      detail: 'From GitHub or any git address',
      icon: <CloneIcon />,
      run: () => viaDialog('clone'),
    },
    ...recent.map((folder) => ({
      id: folder.path,
      label: folder.name,
      detail: folder.label,
      icon: <ProjectIcon />,
      run: () =>
        void chooseProject(folder.path).then(() => {
          setPicked({ id: folder.path, label: folder.name })
        }),
    })),
  ]
  return {
    title: 'Pick a first project',
    lead: 'The folder your agents work in. You can add more any time.',
    body: (
      <div className="f-onboard__list" role="radiogroup" aria-label="First project">
        {rows.map((one, at) => (
          <button
            key={one.id}
            className="f-onboard__row f-onboard__choice"
            role="radio"
            aria-checked={picked?.id === one.id}
            data-on={picked?.id === one.id || undefined}
            data-recent={at === 3 || undefined}
            onClick={one.run}
          >
            <span className="yl-set__icon">{one.icon}</span>
            <span className="yl-set__words">
              <span className="yl-set__label">
                {picked?.id === one.id ? picked.label : one.label}
              </span>
              <span className="yl-set__about">{one.detail}</span>
            </span>
          </button>
        ))}
      </div>
    ),
    primary: { label: 'Start', run: moves.finish, disabled: !picked },
    skip: { label: 'Skip', aria: 'Skip this step', run: moves.finish },
  }
}

/** The step that is up, as words and actions. Every step's reads are kept live, so the scan of
    earlier chats runs from the first step on and is done by the third. */
export function useStepView(step: Step, moves: StepMoves): StepView {
  const chats = useChatsView(moves)
  const project = useProjectView(moves)
  const setup = useSetup()
  const none =
    setup.known &&
    setup.roster.length > 0 &&
    setup.roster.every((choice) => choice.installed === false)
  if (step === 'welcome') return welcomeView(moves)
  if (step === 'agents') return agentsView(moves, none)
  if (step === 'chats') return chats
  return project
}
