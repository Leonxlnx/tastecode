/**
 * Settings › Devices: a linked computer that lets this one control it (`peer.host`: it was
 * started in a terminal with --allow-control). Laid out as "On this device" is: its checks and
 * agents as rows, and a tray that adds one (HeadlessForm.tsx).
 *
 * A run started here takes that computer's own last commit, in a temporary copy there, so this
 * computer needs no copy of the project. What comes back, Stop and the patch are the page's list
 * of runs (features/fleet/FleetJobs); sending your own edits along is Checks in a chat.
 */
import { useRef, useState } from 'react'
import type { FleetHost, FleetState, FleetTarget } from '@harness/contracts'
import { PROMPT_LENGTH } from '../features/fleet/WorkflowPlan'
import { Fold, FoldEach } from '../Fold'
import { AgentsIcon, PlusIcon, RunningIcon, TaskDoneIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { Heading } from '../Settings'
import { Acts } from './Acts'
import { Issue, KIND_NAME, useFleetDo, type FleetPeer } from './DevicesParts'
import { useEscapeCloses } from './escape'
import { HeadlessForm } from './HeadlessForm'

/** After the row has opened: until then nothing in it takes the focus. */
const FOCUS_MS = 60

export function HeadlessHost({
  fleet,
  peer,
  host,
}: {
  fleet: FleetState
  peer: FleetPeer
  host: FleetHost
}) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  useEscapeCloses(open, close)
  const targets = peer.targets.filter((target) => target.projectId !== undefined)
  const why = !peer.online ? 'Offline' : host.projects.length === 0 ? 'No project there' : ''
  return (
    <>
      <Heading title={`On ${peer.name}`} />
      <p className="yl-set__hint">
        Runs use the last commit of a project there, in a temporary copy, so you need no copy of the
        project here. To send edits you made here, use Checks in a chat. Both computers need the
        commit your edits are based on.
      </p>
      <p className="yl-set__hint f-dev-projects">
        {host.projects.length === 0 ? (
          <>
            It has no project yet. Start it again from a Git project, or with{' '}
            <code>--project &lt;path&gt;</code>.
          </>
        ) : (
          <>
            {host.projects.length === 1 ? 'Project' : 'Projects'} there:{' '}
            {host.projects.map((project) => (
              <code key={project.id}>{project.name}</code>
            ))}
          </>
        )}
      </p>
      {!peer.online && (
        <p className="yl-set__hint yl-set__hint--high" role="status">
          {peer.name} is offline. You can run and change what is set up there once it is back.
        </p>
      )}
      <div
        className="yl-set__sheet"
        role="group"
        aria-label={`On ${peer.name}`}
        data-headless={peer.id}
      >
        <div className="yl-set__card">
          <Fold>
            {targets.length === 0 && <p className="yl-set__loading">Nothing to run there yet.</p>}
          </Fold>
          <FoldEach items={targets} keyOf={(target) => target.id}>
            {(target) => (
              <HeadlessRow
                peer={peer}
                target={target}
                used={fleet.workflows.some((workflow) =>
                  workflow.steps.some(
                    (step) => step.peerId === peer.id && step.targetId === target.id,
                  ),
                )}
              />
            )}
          </FoldEach>
        </div>
        <button
          className="yl-set__add"
          aria-expanded={open}
          disabled={why !== '' && !open}
          onClick={() => setOpen(!open)}
        >
          <span className="yl-set__icon yl-set__plus" data-open={open || undefined}>
            <PlusIcon />
          </span>
          New check or agent
          {why && <span className="yl-set__end">{why}</span>}
        </button>
        <Fold>{open && <HeadlessForm peer={peer} host={host} onDone={close} />}</Fold>
      </div>
    </>
  )
}

function HeadlessRow({
  peer,
  target,
  used,
}: {
  peer: FleetPeer
  target: FleetTarget
  /** A saved workflow has a step that runs it. */
  used: boolean
}) {
  const { busy, error, run } = useFleetDo()
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [started, setStarted] = useState(false)
  const [prompt, setPrompt] = useState('')
  const promptBox = useRef<HTMLTextAreaElement>(null)
  useEscapeCloses(asking, () => setAsking(false))
  const { name, kind } = target
  const agent = kind === 'agent'
  const task = prompt.trim()
  const off = !peer.online || busy !== null

  // One press is one run: the same request sent again after an error (its answer may only have
  // been lost) keeps its id, and anything else gets a new one.
  const last = useRef<{ request: string; id: string } | null>(null)
  const start = () => {
    const action = {
      op: 'startHost' as const,
      peerId: peer.id,
      targetId: target.id,
      version: target.version,
      ...(agent ? { prompt: task } : {}),
    }
    const request = JSON.stringify(action)
    if (last.current?.request !== request) last.current = { request, id: crypto.randomUUID() }
    setStarted(false)
    run({ ...action, requestId: last.current.id }, () => {
      last.current = null
      setStarted(true)
      setPrompt('')
    })
  }

  return (
    <div className="yl-set__account" data-open={open || undefined} data-target={target.id}>
      <div className="yl-set__line f-dev-acts">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setAsking(false)
          }}
        >
          <span className="yl-set__icon">{agent ? <AgentsIcon /> : <TaskDoneIcon />}</span>
          <span className="yl-set__name" title={name}>
            {name}
          </span>
          <span className="yl-set__tag">{KIND_NAME[kind]}</span>
          <span className="yl-set__state">
            <span className="yl-set__state-text">{target.project}</span>
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
        <button
          className="yl-set__btn"
          aria-label={`Run ${name}`}
          disabled={off}
          onClick={() => {
            setOpen(true)
            setAsking(false)
            if (agent) window.setTimeout(() => promptBox.current?.focus(), FOCUS_MS)
            else start()
          }}
        >
          {busy === 'startHost' && <RunningIcon kind="chase" />}
          Run
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note">
              Runs {target.detail || 'it'} in {target.project}, up to {target.minutes} min a run.
            </p>
            {agent && (
              <form
                className="f-dev-task"
                aria-label={`Run ${name}`}
                onSubmit={(e) => {
                  e.preventDefault()
                  if (task && !off) start()
                }}
              >
                <label className="yl-np__field">
                  <span className="yl-np__label">Task</span>
                  <textarea
                    ref={promptBox}
                    className="yl-np__input"
                    rows={3}
                    maxLength={PROMPT_LENGTH}
                    value={prompt}
                    placeholder="For example: Fix the failing tests and say what was wrong."
                    onChange={(e) => {
                      setPrompt(e.target.value)
                      setStarted(false)
                    }}
                  />
                </label>
                <button
                  className="yl-set__btn yl-set__submit"
                  data-ink=""
                  type="submit"
                  disabled={!task || off}
                >
                  {busy === 'startHost' && <RunningIcon kind="chase" />}
                  Start
                </button>
              </form>
            )}
            <Fold>
              {started && (
                <p className="yl-set__note" role="status">
                  Started on {peer.name}. Its output, Stop and any patch are in the list of runs at
                  the end of this page.
                </p>
              )}
            </Fold>
            <Issue text={error} />
            {asking || busy === 'unconfigure' ? (
              <Acts at="asks" className="f-dev-acts">
                <span>
                  Remove {name} from {peer.name}?
                  {used && ' A saved workflow uses it, and won’t run until that step is changed.'}
                </span>
                <button
                  className="yl-set__btn"
                  disabled={busy !== null}
                  onClick={() => setAsking(false)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={off}
                  onClick={() =>
                    run(
                      {
                        op: 'unconfigure',
                        peerId: peer.id,
                        targetId: target.id,
                        version: target.version,
                      },
                      () => setAsking(false),
                    )
                  }
                >
                  {busy === 'unconfigure' && <RunningIcon kind="chase" />}
                  Remove
                </button>
              </Acts>
            ) : (
              <Acts at="acts" className="f-dev-acts">
                <button className="yl-set__btn" disabled={off} onClick={() => setAsking(true)}>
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
