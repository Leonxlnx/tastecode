/**
 * The saved workflows, for Settings: checks and agents on your devices, run one after
 * another or side by side on the same copy of a project. Built from Settings' own sheets, rows
 * and forms, as Schedules is: each a row that opens to what it runs, with Run (WorkflowRun:
 * the edits that go along are chosen there), Edit and Remove; the tray's "New workflow" unfolds
 * the builder. Nothing is drawn until this device is paired with one it can send work to.
 */
import type { FleetState, FleetWorkflow } from '@harness/contracts'
import { useCallback, useState } from 'react'
import { copyText } from '../../clipboard'
import { Fold, FoldEach } from '../../Fold'
import { RunningIcon } from '../../icons'
import { ChevronIcon } from '../../pages/NavIcons'
import { Heading } from '../../Settings'
import { Acts } from '../../settings/Acts'
import { useEscapeCloses } from '../../settings/escape'
import { AddRow, InPlace } from '../../settings/Form'
import '../../styles/features/fleet-workflows.css'
import { fleetAction, useFleet } from './store'
import { WorkflowForm } from './WorkflowForm'
import { WorkflowOutline } from './WorkflowOutline'
import { devicesOf, offersOf, problemOf, reasonOf } from './WorkflowPlan'
import { WorkflowRun } from './WorkflowRun'

export function FleetWorkflows() {
  const state = useFleet()
  if (!state || (devicesOf(state).length === 0 && state.workflows.length === 0)) return null
  return <Workflows state={state} />
}

function Workflows({ state }: { state: FleetState }) {
  const [form, setForm] = useState<'new' | FleetWorkflow | null>(null)
  const closeForm = useCallback(() => setForm(null), [])
  const open = form !== null
  useEscapeCloses(open, closeForm)
  const none = offersOf(state).length === 0
  return (
    <>
      <Heading title="Workflows" />
      <p className="yl-set__hint">
        Run checks and agents here or on a linked computer. Each step uses its own copy of the
        project. Results come back here.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Fold>
            {state.workflows.length === 0 && none && (
              <p className="yl-set__loading">
                Your computers offer nothing to run yet. Share a check or an agent on one of them.
              </p>
            )}
          </Fold>
          <FoldEach items={state.workflows} keyOf={(workflow) => workflow.id}>
            {(workflow) => (
              <InPlace
                form={
                  form !== null &&
                  form !== 'new' &&
                  form.id === workflow.id && (
                    <WorkflowForm
                      key={workflow.id}
                      state={state}
                      editing={form}
                      onDone={closeForm}
                    />
                  )
                }
              >
                <WorkflowRow state={state} workflow={workflow} onEdit={() => setForm(workflow)} />
              </InPlace>
            )}
          </FoldEach>
        </div>
        <AddRow
          label="New workflow"
          end={state.workflows.length === 0 && !none && 'None yet'}
          open={form === 'new'}
          disabled={none}
          onOpen={() => setForm('new')}
        >
          <WorkflowForm key="new" state={state} editing={null} onDone={closeForm} />
        </AddRow>
      </div>
    </>
  )
}

function WorkflowRow({
  state,
  workflow,
  onEdit,
}: {
  state: FleetState
  workflow: FleetWorkflow
  onEdit: () => void
}) {
  const [open, setOpen] = useState(false)
  const [doing, setDoing] = useState<'run' | 'remove' | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [started, setStarted] = useState(false)
  const [hooks, setHooks] = useState(false)
  const [url, setUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const changeHook = async (enabled: boolean) => {
    setBusy(true)
    setFailed(null)
    try {
      const answer = await fleetAction({ op: 'webhook', id: workflow.id, enabled })
      setUrl(answer.url ?? '')
      setCopied(false)
      if (!enabled) setHooks(false)
    } catch (error) {
      setFailed(reasonOf(error))
    } finally {
      setBusy(false)
    }
  }
  useEscapeCloses(doing !== null, () => setDoing(null))
  const project = state.projects.find((one) => one.path === workflow.projectPath)
  const problem = project
    ? problemOf(state, workflow.steps)
    : 'Its project is no longer in the app. Choose another one with Edit.'

  const remove = () => {
    setBusy(true)
    setFailed(null)
    fleetAction({ op: 'remove', id: workflow.id }).catch((error: unknown) => {
      setBusy(false)
      setDoing(null)
      setFailed(reasonOf(error))
    })
  }

  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setHooks(false)
            setUrl('')
            setDoing(null)
            setStarted(false)
          }}
        >
          <span
            className="yl-set__icon yl-set__status"
            data-status={problem ? undefined : 'connected'}
          >
            <span className="yl-set__dot" />
          </span>
          <span className="yl-set__name">{workflow.name}</span>
          <span className="yl-set__state">
            {problem ? 'Needs a change' : workflow.daily ? `Every day at ${workflow.daily}` : ''}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note">{project?.name ?? workflow.projectPath}</p>
            <WorkflowOutline state={state} steps={workflow.steps} />
            {workflow.daily && (
              <p className="yl-set__note">
                Every day at {workflow.daily}, if the project has no uncommitted edits
                {workflow.lastDate ? `. Last tried on ${workflow.lastDate}` : ''}.
              </p>
            )}
            {problem && (
              <p className="yl-set__note yl-set__note--error">
                {problem}
                {project && ' Edit it to go on.'}
              </p>
            )}
            <Fold>{started && <p className="yl-set__note">Started.</p>}</Fold>
            <Fold>
              {failed && (
                <p className="yl-set__note yl-set__note--error" role="alert">
                  {failed}
                </p>
              )}
            </Fold>
            {doing === 'remove' ? (
              <Acts at="asks">
                <span>Remove {workflow.name}?</span>
                <button className="yl-set__btn" disabled={busy} onClick={() => setDoing(null)}>
                  Cancel
                </button>
                <button className="yl-set__btn" data-ink="" disabled={busy} onClick={remove}>
                  {busy && <RunningIcon kind="chase" />}
                  Remove
                </button>
              </Acts>
            ) : (
              <Acts at="acts" className="f-flow-wrap">
                <button
                  className="yl-set__btn"
                  aria-expanded={doing === 'run'}
                  disabled={problem !== null}
                  onClick={() => {
                    setStarted(false)
                    setDoing(doing === 'run' ? null : 'run')
                  }}
                >
                  Run…
                </button>
                <button
                  className="yl-set__btn"
                  aria-expanded={hooks}
                  onClick={() => setHooks(!hooks)}
                >
                  {workflow.webhook ? 'Webhook on' : 'Webhook…'}
                </button>
                <button className="yl-set__btn" onClick={onEdit}>
                  Edit
                </button>
                <button className="yl-set__btn" onClick={() => setDoing('remove')}>
                  Remove
                </button>
              </Acts>
            )}
            {open && hooks && !doing && (
              <div>
                <p className="yl-set__note">
                  A local program with this private address can run the saved steps while Syntax is
                  open. The project must have no uncommitted changes. Send a POST with a unique
                  event ID as plain text. Reusing an ID will not repeat a run.
                </p>
                {workflow.webhook && url && (
                  <input
                    readOnly
                    aria-label="Private webhook address"
                    className="f-flow-address"
                    value={url}
                    onFocus={(event) => event.target.select()}
                  />
                )}
                <div className="yl-set__ask f-flow-wrap">
                  {workflow.webhook && url && (
                    <button
                      className="yl-set__btn"
                      onClick={() =>
                        void copyText(url).then(
                          () => setCopied(true),
                          () => setFailed('Copy the address from the field above.'),
                        )
                      }
                    >
                      {copied ? 'Copied' : 'Copy address'}
                    </button>
                  )}
                  <button
                    className="yl-set__btn"
                    disabled={busy || !!problem}
                    onClick={() => void changeHook(true)}
                  >
                    {workflow.webhook ? 'Replace address' : 'Enable webhook'}
                  </button>
                  {workflow.webhook && (
                    <button
                      className="yl-set__btn"
                      disabled={busy}
                      onClick={() => void changeHook(false)}
                    >
                      Disable webhook
                    </button>
                  )}
                </div>
                <p className="yl-set__note">
                  The address is shown once. Editing this workflow turns its webhook off.
                </p>
              </div>
            )}
            {open && doing === 'run' && (
              <WorkflowRun
                key={workflow.projectPath}
                projectPath={workflow.projectPath}
                plan={
                  problem ?? {
                    name: workflow.name,
                    projectPath: workflow.projectPath,
                    steps: workflow.steps,
                  }
                }
                onStarted={() => {
                  setDoing(null)
                  setStarted(true)
                }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
