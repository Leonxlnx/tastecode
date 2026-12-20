/**
 * What each of the first start's four steps says and offers (Onboarding.tsx draws them in
 * either shell): the welcome, the agents found on this computer, the chats other agents saved
 * here, and the first project. Nothing here starts a sign-in, an install, an import or a clone
 * by itself: each starts only from its own button.
 */
import { lazy, Suspense, useState, type CSSProperties, type ReactNode } from 'react'
import type { Agent, AgentChoice, AgentRun, SignInTerminal } from '@yolren/contracts'
import { cancelSignIn, nameOf, signIn as signInTo, useAgents } from '../../agents'
import { pickFolder } from '../../host'
import { RunningIcon } from '../../icons'
import {
  CheckIcon,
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
import { firstStartRoster, markOf } from './roster'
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

/** How a row reads: `ready` (a check), `busy` (it works on it), `idle` (quiet words), `problem`. */
export type RowTone = 'ready' | 'busy' | 'idle' | 'problem'

export type RowState = {
  tone: RowTone
  /** The row's few words beside the action; none where the action says it all. */
  text?: string
  /** The one thing to do with it. */
  act?: StepAction
  /** A longer word for a hover (the account it is signed in as). */
  hint?: string
}

/** What an agent's row says and offers, as few words as can say it. Nothing here starts
    anything; each action starts only from its button. */
export function rowState(
  choice: AgentChoice,
  agent: Agent | undefined,
  run: AgentRun | undefined,
): RowState {
  if (run?.phase === 'running') return { tone: 'busy', text: 'Installing' }
  if (choice.installed === null) return { tone: 'busy', text: 'Looking' }
  if (!choice.installed) {
    const install: StepAction = {
      label: run?.phase === 'failed' ? 'Try again' : 'Install',
      aria: `Install ${choice.name}`,
      run: () => installAgent(choice.id),
    }
    if (choice.canInstall)
      return run?.phase === 'failed'
        ? { tone: 'problem', text: 'Couldn’t install', act: install }
        : { tone: 'idle', act: install }
    const page = agent?.install?.url
    return page
      ? {
          tone: 'idle',
          act: {
            label: 'Get it',
            aria: `Get ${choice.name} from its website`,
            run: () => openPage(page),
          },
        }
      : { tone: 'idle', text: 'Not installed' }
  }
  if (!choice.added || !agent)
    return {
      tone: 'idle',
      act: { label: 'Add', aria: `Add ${choice.name}`, run: () => listAgent(choice.id, true) },
    }
  const account = agent.accounts.find((one) => one.id === agent.active)
  const signIn: StepAction | undefined =
    account && agent.login
      ? {
          label: 'Sign in',
          aria: `Sign in to ${choice.name}`,
          run: () => signInTo(agent.id, account.id),
        }
      : undefined
  if (account?.signingIn)
    return {
      tone: 'busy',
      text: account.signingIn === 'browser' ? 'Waiting for your browser' : 'Signing in',
      act: {
        label: 'Cancel',
        aria: `Stop signing in to ${choice.name}`,
        run: () => cancelSignIn(agent.id, account.id),
      },
    }
  // The reason in a few words; the tool's own sentence ("CLI could not start. Check the
  // executable…") only on hover.
  if (account?.problem)
    return {
      tone: 'problem',
      text: 'Not ready',
      hint: plainProblem(account.problem),
      ...(signIn ? { act: signIn } : {}),
    }
  if (account?.signedIn) return { tone: 'ready', text: 'Signed in', hint: nameOf(agent, account) }
  if (account?.signedIn === false && signIn) return { tone: 'idle', act: signIn }
  if (account?.signedIn === null) return { tone: 'busy', text: 'Checking' }
  return { tone: 'ready', text: 'Ready' }
}

/** A page in the person's own browser (the desktop shell sends a window.open there). */
const openPage = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')

/** While a sign-in in the tool's own terminal runs: its code and page, plainly; the terminal
    itself only folded away, or open when the tool asks something there. */
function SignInPanel({
  agent,
  account,
  terminal,
}: {
  agent: Agent
  account: string
  terminal: SignInTerminal
}) {
  const plain = !!(terminal.code || terminal.url)
  const [open, setOpen] = useState(false)
  return (
    <div className="f-onboard__signin">
      {terminal.code && (
        <p className="f-onboard__code">
          <span className="f-onboard__code-value">{terminal.code}</span>
          <button
            className="f-onboard__mini"
            onClick={() => void navigator.clipboard?.writeText(terminal.code!)}
          >
            Copy
          </button>
        </p>
      )}
      {plain && (
        <p className="f-onboard__signin-acts">
          {terminal.url && (
            <button className="f-onboard__mini" onClick={() => openPage(terminal.url!)}>
              Open the page again
            </button>
          )}
          <button className="f-onboard__mini" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide details' : 'Details'}
          </button>
        </p>
      )}
      {(!plain || open) && (
        <Suspense fallback={null}>
          <SignInScreen
            agent={agent.id}
            account={account}
            terminal={{ output: terminal.output, offset: terminal.offset }}
          />
        </Suspense>
      )}
    </div>
  )
}

function AgentRow({ choice, agent, run }: { choice: AgentChoice; agent?: Agent; run?: AgentRun }) {
  const state = rowState(choice, agent, run)
  const account = agent?.accounts.find((one) => one.id === agent.active)
  return (
    <li className="f-onboard__agent" data-tone={state.tone}>
      <div className="f-onboard__row">
        <span className="f-onboard__logo">
          <ProviderLogo src={markOf(choice)} />
        </span>
        <span className="f-onboard__name">{choice.name}</span>
        {state.text && (
          <span className="f-onboard__state" title={state.hint}>
            {state.tone === 'ready' && <CheckIcon size={14} />}
            {state.tone === 'busy' && <RunningIcon kind="chase" />}
            {state.text}
          </span>
        )}
        {state.act && (
          <button
            className="f-onboard__act"
            data-quiet={state.act.label === 'Cancel' || undefined}
            aria-label={state.act.aria}
            onClick={state.act.run}
          >
            {state.act.label}
          </button>
        )}
      </div>
      {run?.phase === 'running' && (
        <span
          className="f-onboard__progress"
          role="progressbar"
          aria-label={`Installing ${choice.name}`}
        >
          <span />
        </span>
      )}
      {agent && account?.signingIn && account.signInTerminal && (
        <SignInPanel agent={agent} account={account.id} terminal={account.signInTerminal} />
      )}
    </li>
  )
}

function AgentList() {
  const setup = useSetup()
  const { agents } = useAgents()
  if (!setup.known)
    return (
      <p className="f-onboard__looking" role="status">
        <RunningIcon kind="chase" /> Looking…
      </p>
    )
  const shown = firstStartRoster(setup.roster)
  const agentOf = (choice: AgentChoice) => agents.find((one) => one.id === choice.id)
  const ready = shown.filter((choice) => agentOf(choice)?.accounts.some((one) => one.signedIn))
  return (
    <>
      <ul className="f-onboard__agents">
        {shown.map((choice) => (
          <AgentRow
            key={choice.id}
            choice={choice}
            agent={agentOf(choice)}
            run={setup.runs.find((one) => one.agent === choice.id && one.kind === 'install')}
          />
        ))}
      </ul>
      {/* For a screen reader, as signing in changes it; the rows show it. */}
      <p className="f-onboard__sr" role="status">
        {plural(ready.length, 'agent')} signed in
      </p>
    </>
  )
}

function agentsView(moves: StepMoves): StepView {
  return {
    title: 'Your agents',
    lead: 'Sign in to the ones you use.',
    body: <AgentList />,
    primary: { label: 'Continue', run: moves.next },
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
  if (step === 'welcome') return welcomeView(moves)
  if (step === 'agents') return agentsView(moves)
  if (step === 'chats') return chats
  return project
}
