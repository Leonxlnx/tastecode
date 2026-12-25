/**
 * What each of the first start's four steps says and offers (Onboarding.tsx draws them in
 * either shell): the welcome, the agents found on this computer, the chats other agents saved
 * here, and the first project. Nothing here starts a sign-in, an install, an import or a clone
 * by itself: each starts only from its own button.
 */
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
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
import { foundNone, stillLooking, useImports } from '../imports/imports'
import { ImportPicker, type PickerActions } from '../imports/ImportPicker'
import { answerImportOffer } from '../imports/ImportOffer'
import { firstStartRoster, markOf } from './roster'
import type { Step } from './state'

const SignInScreen = lazy(() => import('../../settings/SignInScreen'))

export type StepAction = {
  label: string
  run: () => void
  disabled?: boolean
  aria?: string
  /** Drawn as the quiet way on, not the white primary. */
  quiet?: boolean
  /** Not a button: what is under way, in the primary's place (chats being brought in). */
  working?: boolean
}

export type StepView = {
  title: string
  /** Beside the title (the chats step: the marks of the agents the chats come from). */
  aside?: ReactNode
  lead?: string
  body?: ReactNode
  /** What Enter does; none while there is nothing to go on with yet. */
  primary?: StepAction
  /** The quiet way past the step, beside the main action. */
  skip?: StepAction
  /** A quiet line beside the actions (the picker's running total). */
  note?: string
  /** The primary's place is kept while the step has none yet (the chats step before a choice). */
  reserve?: boolean
  /** Something runs that going back or past would leave unclear (chats being brought in). */
  busy?: boolean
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

/**
 * Where an agent's mark rests on a step. The marks themselves are one set of objects drawn
 * over every step (Flock in Onboarding.tsx): a slot only says where and how large, and the
 * mark travels there. A step without a slot for an agent lets its mark go.
 */
export function Slot({ id, size }: { id: string; size: number }) {
  return (
    <span
      className="f-onboard__slot"
      data-slot={id}
      style={{ width: size, height: size } as CSSProperties}
      aria-hidden
    />
  )
}

/** The agents' places in a row under the welcome's line: what the app brings together. */
function WelcomeAgents() {
  const setup = useSetup()
  const shown = firstStartRoster(setup.roster)
  return (
    <ul className="f-onboard__marks" aria-label="Agents">
      {shown.map((choice) => (
        <li key={choice.id} className="f-onboard__mark-agent" title={choice.name}>
          <Slot id={choice.id} size={30} />
          <span className="f-onboard__mark-name">{choice.name}</span>
        </li>
      ))}
    </ul>
  )
}

function welcomeView(moves: StepMoves): StepView {
  return {
    hero: true,
    // The promise is the headline; the name lives in the mark above it.
    title: 'Every coding agent you use, in one calm place.',
    body: <WelcomeAgents />,
    primary: { label: 'Get started', run: moves.next },
    skip: { label: 'Skip setup', run: moves.skipAll },
  }
}

/** The app's mark above the welcome's name. */
export function WelcomeMark() {
  // The wrap carries the one bloom of light the mark arrives with on the first paint.
  return (
    <span className="f-onboard__mark-wrap">
      <img className="f-onboard__mark" src={logo} alt={PRODUCT_NAME} draggable={false} />
    </span>
  )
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
      text: account.signingIn === 'browser' ? 'Finish in your browser' : 'Signing in',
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

/** After this long waiting, the tile also offers what the sign-in's own tool shows. */
const AGAIN_AFTER_MS = 10_000

/** A press on a tile answers in the same frame: it waits for the browser at once, before the
    agent reports that its sign-in started (or after a few seconds without word, it lets go). */
function usePressed(account: Agent['accounts'][number] | undefined) {
  const [pressed, setPressed] = useState(false)
  const answered = !!account?.signingIn || !!account?.signedIn || !!account?.problem
  useEffect(() => {
    if (!pressed) return
    if (answered) return setPressed(false)
    const stop = setTimeout(() => setPressed(false), 8000)
    return () => clearTimeout(stop)
  }, [pressed, answered])
  return [pressed && !answered, () => setPressed(true)] as const
}

/** Whether a wait has gone on long enough to offer more than Cancel. */
function useLongWait(waiting: boolean) {
  const [long, setLong] = useState(false)
  useEffect(() => {
    if (!waiting) return setLong(false)
    const at = setTimeout(() => setLong(true), AGAIN_AFTER_MS)
    return () => clearTimeout(at)
  }, [waiting])
  return long
}

/**
 * One agent as a tile of the stage: its mark (drawn by the flock over its slot), its name, one
 * line of how it stands. The whole tile is the target; a waiting tile keeps one quiet way to stop.
 * The tile never changes size: every state is one line in the same place.
 */
function AgentTile({
  choice,
  agent,
  run,
  onDetails,
}: {
  choice: AgentChoice
  agent?: Agent
  run?: AgentRun
  onDetails: (id: string) => void
}) {
  const account = agent?.accounts.find((one) => one.id === agent.active)
  const [pressed, press] = usePressed(account)
  const found = rowState(choice, agent, run)
  // Signed in while this tile is up (not already signed in when it came): its moment plays once.
  const [landed, setLanded] = useState(false)
  const toneWas = useRef(found.tone)
  useEffect(() => {
    if (found.tone === 'ready' && toneWas.current !== 'ready') setLanded(true)
    toneWas.current = found.tone
  }, [found.tone])
  const state: RowState =
    pressed && agent && account
      ? {
          tone: 'busy',
          text: 'Finish in your browser',
          act: {
            label: 'Cancel',
            aria: `Stop signing in to ${choice.name}`,
            run: () => cancelSignIn(agent.id, account.id),
          },
        }
      : found
  const act = state.act
  const cancel = act?.label === 'Cancel' ? act : undefined
  const main = act && !cancel ? act : undefined
  const terminal = account?.signingIn ? account.signInTerminal : undefined
  const long = useLongWait(!!account?.signingIn)
  const hit = useRef<HTMLButtonElement>(null)
  const stop = useRef<HTMLButtonElement>(null)
  // The pressed tile gives way to its cancel: the focus goes with it, and back once it is done.
  const keep = useRef(false)
  useLayoutEffect(() => {
    if (!keep.current) return
    const quiet = { preventScroll: true, focusVisible: false } as FocusOptions
    if (cancel) stop.current?.focus(quiet)
    else if (main) hit.current?.focus(quiet)
    else return
    keep.current = false
  }, [!!cancel, !!main])
  const onMain = main
    ? () => {
        if (main.label === 'Sign in') {
          keep.current = true
          press()
        }
        main.run()
      }
    : undefined
  const code = state.tone === 'busy' ? terminal?.code : undefined
  // One line under the name: who it is signed in as, what it is doing, or what went wrong.
  // Always a second line, so the name keeps its baseline when the state changes.
  // Signed out says nothing (its button says it): six "Not signed in" lines were noise.
  const secondary = state.tone === 'ready' ? (state.hint ?? state.text) : state.text
  const words = code ? (
    <span className="f-onboard__state">
      Enter
      <button
        className="f-onboard__code"
        title="Copy the code"
        aria-label={`Copy the code ${code}`}
        onClick={() => void navigator.clipboard?.writeText(code)}
      >
        {code}
      </button>
    </span>
  ) : secondary ? (
    <span className="f-onboard__state" title={state.hint}>
      {secondary}
    </span>
  ) : null
  // The tile's one control place: the action, the live sign while it works, or the settled tick.
  const control =
    state.tone === 'ready' ? (
      <span className="f-onboard__done" aria-label="Signed in">
        <CheckIcon size={14} />
      </span>
    ) : cancel ? (
      <>
        {/* After a long wait the tool's terminal can be opened (a page may end in a code to
            paste there), with the page to open again over it; until then the working sign. Only
            one of the two takes the place, so the name keeps its width (the row is narrow). */}
        {terminal && !code && long && (
          <button className="f-onboard__mini" onClick={() => onDetails(choice.id)}>
            Details
          </button>
        )}
        {/* The main UI's working sign with its track, so it reads at a glance on the glass. */}
        {!code && !long && <RunningIcon kind="loop" />}
        <button
          ref={stop}
          className="f-onboard__mini"
          aria-label={cancel.aria}
          onClick={cancel.run}
        >
          Cancel
        </button>
      </>
    ) : main ? (
      <span className="f-onboard__btn" aria-hidden>
        {main.label}
      </span>
    ) : state.tone === 'busy' ? (
      <RunningIcon kind="chase" />
    ) : null
  return (
    <li
      className="f-onboard__tile"
      data-tone={state.tone}
      data-agent={choice.id}
      data-landed={(landed && state.tone === 'ready') || undefined}
    >
      <span className="f-onboard__tile-light" aria-hidden />
      {onMain && (
        <button
          ref={hit}
          className="f-onboard__hit"
          aria-label={`${choice.name}, ${main!.label}`}
          onClick={onMain}
        />
      )}
      <Slot id={choice.id} size={30} />
      <span className="f-onboard__tile-words" data-single={!words || undefined}>
        <span className="f-onboard__name">{choice.name}</span>
        {words ?? <span className="f-onboard__state" aria-hidden />}
      </span>
      <span className="f-onboard__control">{control}</span>
      {run?.phase === 'running' && (
        <span
          className="f-onboard__progress"
          role="progressbar"
          aria-label={`Installing ${choice.name}`}
        >
          <span />
        </span>
      )}
    </li>
  )
}
/** A sign-in that asks something in the tool's own terminal: shown on request under the tiles. */
function SignInDetails({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const account = agent.accounts.find((one) => one.id === agent.active)
  const terminal = account?.signingIn ? account.signInTerminal : undefined
  if (!account || !terminal) return null
  return (
    <div className="f-onboard__details">
      <button className="f-onboard__mini" onClick={onClose}>
        Hide details
      </button>
      <Suspense fallback={null}>
        <SignInScreen
          agent={agent.id}
          account={account.id}
          terminal={{
            output: terminal.output,
            offset: terminal.offset,
            ...(terminal.url ? { url: terminal.url } : {}),
          }}
        />
      </Suspense>
    </div>
  )
}

function AgentList() {
  const setup = useSetup()
  const { agents } = useAgents()
  const [details, setDetails] = useState<string | null>(null)
  if (!setup.known)
    return (
      <p className="f-onboard__looking" role="status">
        <RunningIcon kind="loop" /> Looking…
      </p>
    )
  const shown = firstStartRoster(setup.roster)
  const agentOf = (choice: AgentChoice) => agents.find((one) => one.id === choice.id)
  const ready = shown.filter((choice) => agentOf(choice)?.accounts.some((one) => one.signedIn))
  const open = details ? agents.find((one) => one.id === details) : undefined
  return (
    <>
      <ul className="f-onboard__tiles">
        {shown.map((choice) => (
          <AgentTile
            key={choice.id}
            choice={choice}
            agent={agentOf(choice)}
            run={setup.runs.find((one) => one.agent === choice.id && one.kind === 'install')}
            onDetails={setDetails}
          />
        ))}
      </ul>
      {open && <SignInDetails agent={open} onClose={() => setDetails(null)} />}
      {/* For a screen reader, as signing in changes it; the tiles show it. */}
      <p className="f-onboard__sr" role="status">
        {plural(ready.length, 'agent')} signed in
      </p>
    </>
  )
}

function useAgentsView(moves: StepMoves): StepView {
  const setup = useSetup()
  const { agents } = useAgents()
  const shown = firstStartRoster(setup.roster)
  const signed = shown.filter((choice) =>
    agents.find((one) => one.id === choice.id)?.accounts.some((one) => one.signedIn),
  )
  const any = signed.length > 0
  return {
    title: 'Your agents',
    lead:
      any && signed.length === shown.length
        ? 'You are signed in to all of them.'
        : 'Sign in to the ones you use.',
    body: <AgentList />,
    // With nobody signed in yet, going on is the quiet way past, not a done.
    primary: { label: 'Continue', run: moves.next, quiet: !any },
  }
}

/** Beside a later step's title: the agents signed in, gathered small. Their marks fly here. */
function ReadyGroup() {
  const setup = useSetup()
  const { agents } = useAgents()
  const signed = firstStartRoster(setup.roster).filter((choice) =>
    agents.find((one) => one.id === choice.id)?.accounts.some((one) => one.signedIn),
  )
  if (signed.length === 0) return null
  return (
    <span className="f-onboard__ready" aria-label={`${plural(signed.length, 'agent')} ready`}>
      {signed.map((choice) => (
        <span key={choice.id} className="f-onboard__ready-mark" title={choice.name}>
          <Slot id={choice.id} size={20} />
        </span>
      ))}
    </span>
  )
}

function useChatsView(moves: StepMoves): StepView {
  const imports = useImports()
  const setup = useSetup()
  const { agents } = useAgents()
  // The agents signed in a step ago: their chats start chosen (nothing starts by itself).
  const signedIds = firstStartRoster(setup.roster)
    .filter((choice) =>
      agents.find((one) => one.id === choice.id)?.accounts.some((a) => a.signedIn),
    )
    .map((choice) => choice.id)
  const [actions, setActions] = useState<PickerActions | null>(null)
  const looking = stillLooking(imports)
  const title = 'Bring your chats along'
  const aside = <ReadyGroup />
  const leave = () => {
    answerImportOffer()
    moves.next()
  }
  const skip: StepAction = { label: 'Skip', aria: 'Skip this step', run: leave }
  if (looking && !actions)
    return {
      title,
      aside,
      lead: 'From the agents you already use.',
      body: (
        <p className="f-onboard__looking" role="status">
          <RunningIcon kind="loop" /> Looking…
        </p>
      ),
      skip,
      // The place of the way on is kept from the start: Not now never moves.
      reserve: true,
    }
  // Once the picker is up it stays up: when the chats are in, the offer is empty, but the picker
  // shows its done state in place (swapping it out here remounted the whole step's content).
  if (foundNone(imports) && !actions && imports.job?.state !== 'running')
    return {
      title,
      aside,
      lead: 'No chats from other agents on this computer.',
      primary: { label: 'Continue', run: leave },
    }
  const done = !!actions?.done
  const running = imports.job?.state === 'running'
  return {
    title,
    aside,
    body: (
      <ImportPicker
        prefer={signedIds}
        surface="bare"
        listHeight={300}
        onActions={setActions}
        onFinished={() => answerImportOffer()}
      />
    ),
    // While chats come in, the picker's own line says how far. The server goes on with them, and
    // Settings › Import chats shows it: nobody has to wait here for hundreds of chats.
    primary: done
      ? { label: 'Continue', run: leave }
      : running
        ? { label: 'Continue', run: leave, quiet: true }
        : actions
          ? { label: actions.label, run: actions.bring, disabled: actions.disabled }
          : undefined,
    ...(done || running ? {} : { skip }),
    reserve: true,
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

/** The folders already shown stay where they are; what the import finds later comes after them. */
export function inPlace<T extends { path: string }>(shown: string[], found: T[], limit = 4): T[] {
  const kept = shown.flatMap((path) => found.find((folder) => folder.path === path) ?? [])
  return [...kept, ...found.filter((folder) => !shown.includes(folder.path))].slice(0, limit)
}

function useProjectView(moves: StepMoves, up: boolean): StepView {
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
  // Chats still come in while this step is up: a row never moves from under the pointer.
  const [shown, setShown] = useState<string[]>([])
  const recent = inPlace(shown, recentFolders(imports, Infinity))
  if (up && recent.some((folder, at) => folder.path !== shown[at]))
    setShown(recent.map((folder) => folder.path))
  const viaDialog = (kind: 'empty' | 'clone') => {
    setWaiting({ before: workspace.project, kind })
    openNewProject(kind)
  }
  const rows: { id: string; label: string; detail: string; icon: ReactNode; run: () => void }[] = [
    {
      id: 'folder',
      label: 'Open a folder',
      detail: 'On this computer',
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
      detail: 'Start from nothing',
      icon: <NewProjectIcon />,
      run: () => viaDialog('empty'),
    },
    {
      id: 'clone',
      label: 'Clone a repository',
      detail: 'From GitHub or a link',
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
  // Choosing is the action: once a folder is set, the flow is finished.
  const finishing = useRef(false)
  useEffect(() => {
    if (!picked || finishing.current) return
    finishing.current = true
    moves.finish()
  }, [picked])
  const ways = rows.slice(0, 3)
  const recentRows = rows.slice(3)
  /** The folder it is in, written as this computer writes paths. */
  const parentOf = (label: string) => label.replace(/[\\/]?[^\\/]*$/, '')
  return {
    title: 'Pick a first project',
    aside: <ReadyGroup />,
    body: (
      <div className="f-onboard__choices" aria-label="First project">
        {recentRows.length > 0 && (
          <div className="f-onboard__rows">
            {recentRows.map((one) => (
              <button
                key={one.id}
                className="f-onboard__pick f-onboard__choice"
                data-on={picked?.id === one.id || undefined}
                onClick={one.run}
              >
                <span className="f-onboard__pick-icon">{one.icon}</span>
                <span className="f-onboard__pick-name">{one.label}</span>
                <span className="f-onboard__pick-path">{parentOf(one.detail)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="f-onboard__ways">
          {ways.map((one) => (
            <button
              key={one.id}
              className="f-onboard__way f-onboard__choice"
              data-on={picked?.id === one.id || undefined}
              onClick={one.run}
            >
              <span className="f-onboard__way-icon">{one.icon}</span>
              <span className="f-onboard__way-name">
                {picked?.id === one.id ? picked.label : one.label}
              </span>
              <span className="f-onboard__way-detail">{one.detail}</span>
            </button>
          ))}
        </div>
      </div>
    ),
    skip: { label: 'Skip', aria: 'Skip this step', run: moves.finish },
  }
}
/** The step that is up, as words and actions. Every step's reads are kept live, so the scan of
    earlier chats runs from the first step on and is done by the third. */
export function useStepView(step: Step, moves: StepMoves): StepView {
  const chats = useChatsView(moves)
  const agentsStep = useAgentsView(moves)
  const project = useProjectView(moves, step !== 'welcome' && step !== 'agents' && step !== 'chats')
  if (step === 'welcome') return welcomeView(moves)
  if (step === 'agents') return agentsStep
  if (step === 'chats') return chats
  return project
}
