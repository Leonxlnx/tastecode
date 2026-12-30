/** The agents of this computer: one press sets one up, from its install to its sign-in. */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Agent, AgentChoice, AgentRun } from '@yolren/contracts'
import { cancelSignIn, useAgents } from '../../agents'
import { CopyCode } from '../../CopyCode'
import { RunningIcon } from '../../icons'
import { CheckIcon } from '../../pages/NavIcons'
import { ProviderLogo } from '../../ProviderLogo'
import { useOnToSignIn } from '../agentset/setUp'
import { useSetup } from '../agentset/store'
import { firstStartRoster, markOf } from './roster'
import { Rows } from './Rows'
import { rowState, type RowState } from './rowState'
import type { StepMoves, StepView } from './view'

const SignInScreen = lazy(() => import('../../settings/SignInScreen'))

/** After this long waiting, the row also offers what the sign-in's own tool shows. */
const LONG_MS = 10_000
/** An installed tool is found within this, or it isn't where it said. */
const FOUND_MS = 15_000

/** A press answers in the same frame: it waits for the browser at once, before the agent reports
    that its sign-in started (or after a few seconds without word, it lets go). */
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
function useLongWait(waiting: boolean, ms = LONG_MS) {
  const [long, setLong] = useState(false)
  useEffect(() => {
    if (!waiting) return setLong(false)
    const at = setTimeout(() => setLong(true), ms)
    return () => clearTimeout(at)
  }, [waiting, ms])
  return long
}

/** What stands at the end of an agent's row: that it is there, how it goes, or its one button. */
function AgentEnd({
  choice,
  agent,
  run,
  onDetails,
  onSetUp,
}: {
  choice: AgentChoice
  agent?: Agent | undefined
  run?: AgentRun | undefined
  onDetails: (id: string) => void
  /** Its install was started here: its sign-in comes next. */
  onSetUp: (id: string) => void
}) {
  const account = agent?.accounts.find((one) => one.id === agent.active)
  const [pressed, press] = usePressed(account)
  const late = useLongWait(run?.phase === 'done' && !choice.installed, FOUND_MS)
  const found = rowState(choice, agent, run, late)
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
  const { act } = state
  const terminal = account?.signingIn ? account.signInTerminal : undefined
  const long = useLongWait(!!account?.signingIn)
  // Its button turns into Cancel and back: the focus stays on it.
  const button = useRef<HTMLButtonElement>(null)
  const keep = useRef(false)
  useLayoutEffect(() => {
    if (!keep.current || !act) return
    keep.current = false
    button.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
  }, [act?.label])
  const code = state.tone === 'busy' ? terminal?.code : undefined
  if (state.tone === 'ready')
    return (
      <span className="f-onboard__do" data-tone="ready" title={state.hint}>
        <span className="yl-dd__end">{state.text}</span>
        <span className="f-onboard__check" data-on="" aria-hidden>
          <CheckIcon />
        </span>
      </span>
    )
  return (
    <span className="f-onboard__do" data-tone={state.tone}>
      {code ? (
        <CopyCode code={code} className="f-onboard__code" />
      ) : (
        state.text && (
          <span className="yl-dd__end" title={state.hint}>
            {state.text}
          </span>
        )
      )}
      {/* A page may end in a code to paste into the tool: its terminal can be opened. */}
      {terminal && !code && long && (
        <button className="f-onboard__mini" onClick={() => onDetails(choice.id)}>
          Details
        </button>
      )}
      {state.tone === 'busy' && !long && <RunningIcon kind="chase" />}
      {act && (
        <button
          ref={button}
          className="f-onboard__mini"
          aria-label={act.aria}
          onClick={() => {
            if (act.label === 'Sign in') {
              keep.current = true
              press()
            } else if (!choice.installed && choice.canInstall && act.label !== 'Stop')
              onSetUp(choice.id)
            act.run()
          }}
        >
          {act.label}
        </button>
      )}
    </span>
  )
}

/** A sign-in that asks something in the tool's own terminal, shown on request under the rows. */
function SignInDetails({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const account = agent.accounts.find((one) => one.id === agent.active)
  const terminal = account?.signingIn ? account.signInTerminal : undefined
  const there = !!terminal
  const box = useRef<HTMLDivElement>(null)
  // It opens under all the rows, out of sight, and is only its button until its screen is loaded.
  useEffect(() => {
    const here = box.current
    if (!there || !here) return
    const show = () => here.scrollIntoView({ block: 'nearest' })
    show()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(show)
    watch.observe(here)
    return () => watch.disconnect()
  }, [there])
  if (!account || !terminal) return null
  return (
    <div ref={box} className="f-onboard__terminal">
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

export const Looking = () => (
  <p className="f-onboard__looking" role="status">
    <RunningIcon kind="chase" /> Looking…
  </p>
)

/** The agents signed in on this computer, of those the setup offers. */
export function useSignedIn() {
  const setup = useSetup()
  const { agents } = useAgents()
  const shown = firstStartRoster(setup.roster)
  const agentOf = (choice: AgentChoice) => agents.find((one) => one.id === choice.id)
  const signed = shown.filter((choice) => agentOf(choice)?.accounts.some((one) => one.signedIn))
  return { setup, shown, signed, agentOf }
}

function Agents({ at }: { at: boolean }) {
  const { setup, shown, agentOf } = useSignedIn()
  const [details, setDetails] = useState<string | null>(null)
  const setUp = useOnToSignIn(at, shown)
  if (!setup.known) return <Looking />
  const open = shown.map(agentOf).find((one) => one && one.id === details)
  return (
    <>
      <Rows
        label="Agents"
        rows={shown.map((choice) => ({
          id: choice.id,
          label: choice.name,
          icon: <ProviderLogo src={markOf(choice)} />,
          end: (
            <AgentEnd
              choice={choice}
              agent={agentOf(choice)}
              run={setup.runs.find((one) => one.agent === choice.id && one.kind === 'install')}
              onDetails={setDetails}
              onSetUp={setUp}
            />
          ),
        }))}
      />
      {open && <SignInDetails agent={open} onClose={() => setDetails(null)} />}
    </>
  )
}

export function useAgentsStep({ next, at }: StepMoves): StepView {
  const { setup, shown, signed, agentOf } = useSignedIn()
  // One on its way counts: it goes on by itself behind the next question.
  const coming = shown.some(
    (choice) =>
      setup.runs.some((run) => run.agent === choice.id && run.phase === 'running') ||
      agentOf(choice)?.accounts.some((one) => one.signingIn),
  )
  return {
    word: 'Agents',
    asks: 'Which agents do you use?',
    body: <Agents at={at === 'agents'} />,
    go: { label: signed.length > 0 || coming ? 'Next' : 'Skip for now', run: next },
  }
}
