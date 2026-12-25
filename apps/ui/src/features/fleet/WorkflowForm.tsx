/** The builder: a name, the project whose files are sent, the steps, and whether it also runs
    by itself every day. Saving pins each target at the version shown here. */
import type { FleetState, FleetWorkflow } from '@harness/contracts'
import { useState } from 'react'
import { RunningIcon } from '../../icons'
import { Field } from '../../Settings'
import { projectOf, useWorkspace } from '../../workspace'
import { fleetAction } from './store'
import {
  DAILY_PATTERN,
  draftOf,
  draftsOf,
  NAME_LENGTH,
  offersFor,
  planOf,
  problemOf,
  projectAt,
  reasonOf,
  type DraftStep,
} from './WorkflowPlan'
import { WorkflowSteps } from './WorkflowSteps'

export function WorkflowForm({
  state,
  editing,
  onDone,
}: {
  state: FleetState
  editing: FleetWorkflow | null
  onDone: () => void
}) {
  const here = projectOf(useWorkspace())
  const [name, setName] = useState(editing?.name ?? '')
  const [projectPath, setProjectPath] = useState(
    () => editing?.projectPath ?? (projectAt(state, here.id) ?? state.projects[0])?.path ?? '',
  )
  const [steps, setSteps] = useState<DraftStep[]>(() => {
    if (editing) return draftsOf(editing.steps)
    const project = state.projects.find((one) => one.path === projectPath)
    const first = offersFor(state, project?.name ?? '')[0]
    return first ? [draftOf(first, 0)] : []
  })
  const [daily, setDaily] = useState(editing?.daily !== undefined)
  const [time, setTime] = useState(editing?.daily ?? '09:00')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const plan = planOf(state, name, projectPath, steps)
  const timeOk = !daily || DAILY_PATTERN.test(time.trim())
  const problem =
    steps.length === 0
      ? 'A workflow needs a step.'
      : (problemOf(state, plan.steps) ?? (timeOk ? null : 'Write the time as 09:00.'))
  const ok = plan.name !== '' && projectPath !== '' && problem === null && !busy

  const save = async () => {
    setBusy(true)
    setFailed(null)
    try {
      await fleetAction({
        op: 'save',
        ...(editing ? { id: editing.id } : {}),
        plan,
        ...(daily ? { daily: time.trim() } : {}),
      })
      onDone()
    } catch (error) {
      setFailed(reasonOf(error))
      setBusy(false)
    }
  }

  return (
    <form
      className="yl-set__form"
      aria-label={editing ? `Change ${editing.name}` : 'New workflow'}
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) void save()
      }}
    >
      <Field
        label="Name"
        value={name}
        placeholder="Before a pull request"
        focus
        onChange={(next) => setName(next.slice(0, NAME_LENGTH))}
      />
      <label className="yl-np__field">
        <span className="yl-np__label">Project</span>
        <select
          className="yl-np__input"
          value={projectPath}
          onChange={(e) => setProjectPath(e.target.value)}
        >
          {projectPath === '' && <option value="">Open a project first</option>}
          {projectPath !== '' && !state.projects.some((one) => one.path === projectPath) && (
            <option value={projectPath}>{projectPath} (removed)</option>
          )}
          {state.projects.map((one) => (
            <option key={one.path} value={one.path}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      <WorkflowSteps state={state} steps={steps} onChange={setSteps} />
      <p className="yl-set__about">
        Every step gets the same copy of the project. An agent also gets what the steps before it
        found.
      </p>
      <label className="yl-set__form-row">
        <input type="checkbox" checked={daily} onChange={(e) => setDaily(e.target.checked)} />
        <span className="yl-set__about">Run every day</span>
      </label>
      {daily && (
        <>
          <Field label="Time" value={time} placeholder="09:00" onChange={setTime} />
          <p className="yl-set__about">
            This computer’s time, while the app is running. It runs on the last commit, and only
            when the project has no uncommitted edits.
          </p>
        </>
      )}
      {editing?.webhook && (
        <p className="yl-set__note">Saving changes will turn off this workflow’s webhook.</p>
      )}
      {failed && (
        <p className="yl-set__note yl-set__note--error" role="alert">
          {failed}
        </p>
      )}
      <div className="yl-set__form-row yl-set__form-row--foot">
        <span className="yl-set__about">{problem}</span>
        <button className="yl-set__btn yl-set__submit" data-ink="" type="submit" disabled={!ok}>
          {busy && <RunningIcon kind="chase" />}
          {editing ? 'Save' : 'Add'}
        </button>
      </div>
    </form>
  )
}
