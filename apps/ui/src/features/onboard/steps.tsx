/**
 * What each of the first start's four steps says and offers (Onboarding.tsx draws them in
 * either shell): the welcome, the agents found on this computer, the chats other agents saved
 * here, and the first project. Nothing here starts a sign-in, an install, an import or a clone
 * by itself: each starts only from its own button.
 */
import { lazy, Suspense, useState, type ReactNode } from 'react'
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
import { installAgent, listAgent, useSetup } from '../agentset/store'
import { offerOf, useImports } from '../imports/imports'
import { ImportPicker } from '../imports/ImportPicker'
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
  skip?: StepAction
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

function welcomeView(moves: StepMoves): StepView {
  return {
    title: `Welcome to ${PRODUCT_NAME}`,
    lead: 'One window for the coding agents on this computer.',
    primary: { label: 'Continue', run: moves.next },
    skip: { label: 'Skip', aria: 'Skip setup', run: moves.skipAll },
  }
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

function agentsView(moves: StepMoves): StepView {
  return {
    title: 'Your agents',
    lead: 'Found on this computer.',
    body: <AgentList />,
    primary: { label: 'Continue', run: moves.next },
    skip: { label: 'Skip', aria: 'Skip this step', run: moves.next },
  }
}

function useChatsView(moves: StepMoves): StepView {
  const imports = useImports()
  const [finished, setFinished] = useState(false)
  const offer = offerOf(imports)
  const looking = !imports.known || imports.scanning
  const title = 'Your earlier chats'
  const leave = () => {
    answerImportOffer()
    moves.next()
  }
  const notNow: StepAction = { label: 'Not now', aria: 'Skip this step', run: leave }
  if (finished || imports.job?.state === 'running')
    return {
      title,
      body: <ImportPicker listHeight={280} onFinished={() => setFinished(true)} />,
      primary: { label: 'Continue', run: leave, disabled: !finished },
    }
  if (looking)
    return {
      title,
      body: (
        <p className="f-onboard__looking" role="status">
          <RunningIcon kind="chase" /> Looking…
        </p>
      ),
      skip: notNow,
    }
  if (offer.total === 0)
    return {
      title,
      lead: 'No chats from other agents on this computer.',
      primary: { label: 'Continue', run: leave },
    }
  return {
    title,
    lead: 'Saved by other agents on this computer. Choose what to bring in; the originals stay where they are.',
    body: (
      <ImportPicker
        listHeight={280}
        onSkip={leave}
        skipLabel="Not now"
        onFinished={() => {
          answerImportOffer()
          setFinished(true)
        }}
      />
    ),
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
  const [waiting, setWaiting] = useState<{ before: string } | null>(null)
  if (waiting && !dialog.open) {
    setWaiting(null)
    if (workspace.project !== waiting.before && workspace.project !== NO_FOLDER.id) moves.finish()
  }
  const recent = recentFolders(imports)
  const viaDialog = (kind: 'empty' | 'clone') => {
    setWaiting({ before: workspace.project })
    openNewProject(kind)
  }
  const rows: { id: string; label: string; detail: string; icon: ReactNode; run: () => void }[] = [
    {
      id: 'folder',
      label: 'Existing folder',
      detail: 'One already on this computer',
      icon: <FolderOpenIcon />,
      run: () =>
        void pickFolder().then(async (path) => {
          if (!path) return
          await addFolder(path)
          moves.finish()
        }),
    },
    {
      id: 'empty',
      label: 'Empty folder',
      detail: 'A new folder, ready for code',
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
          moves.finish()
        }),
    })),
  ]
  return {
    title: 'Your first project',
    lead: 'A folder the agents work in.',
    body: (
      <div className="f-onboard__list">
        {rows.map((one, at) => (
          <button
            key={one.id}
            className="f-onboard__row f-onboard__choice"
            data-first={at === 0 || undefined}
            data-recent={at === 3 || undefined}
            onClick={one.run}
          >
            <span className="yl-set__icon">{one.icon}</span>
            <span className="yl-set__words">
              <span className="yl-set__label">{one.label}</span>
              <span className="yl-set__about">{one.detail}</span>
            </span>
          </button>
        ))}
      </div>
    ),
    skip: { label: 'Skip', aria: 'Skip this step', run: moves.finish },
  }
}

/** The step that is up, as words and actions. Every step's reads are kept live, so the scan of
    earlier chats runs from the first step on and is done by the third. */
export function useStepView(step: Step, moves: StepMoves): StepView {
  const chats = useChatsView(moves)
  const project = useProjectView(moves)
  if (step === 'welcome') return welcomeView(moves)
  if (step === 'agents') return agentsView(moves)
  if (step === 'chats') return chats
  return project
}
