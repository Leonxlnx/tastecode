/** The builder: a name, the project whose files are sent, the steps, and whether it also runs
    by itself every day. Saving pins each target at the version shown here. */
import type { FleetState, FleetWorkflow } from '@harness/contracts'
import { useState } from 'react'
import { folderName } from '../../places'
import { Choice, Form, Title, When } from '../../settings/Form'
import { Pick } from '../../settings/parts'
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
  const ok = plan.name !== '' && projectPath !== '' && problem === null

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

  const listed = state.projects.some((one) => one.path === projectPath)
  return (
    <Form
      name={editing ? `Change ${editing.name}` : 'New workflow'}
      verb={editing ? 'Save' : 'Add'}
      ok={ok}
      busy={busy}
      error={failed ?? undefined}
      note={problem ?? 'Every step starts from the same state of the project.'}
      choices={
        <>
          <Pick
            label="Starts"
            value={daily ? 'daily' : 'asked'}
            options={[
              { id: 'asked', label: 'When I run it' },
              { id: 'daily', label: 'Every day' },
            ]}
            onChange={(how) => setDaily(how === 'daily')}
          />
          {daily && (
            <Choice word="at">
              <When label="Time" type="time" value={time} onChange={setTime} />
            </Choice>
          )}
          <Choice word="in">
            <Pick
              label="Project"
              value={projectPath}
              none="Open a project first"
              disabled={state.projects.length === 0}
              options={[
                ...(projectPath !== '' && !listed
                  ? [{ id: projectPath, label: `${folderName(projectPath)} (removed)` }]
                  : []),
                ...state.projects.map((one) => ({ id: one.path, label: one.name })),
              ]}
              onChange={setProjectPath}
            />
          </Choice>
        </>
      }
      before={
        (daily || editing?.webhook) && (
          <>
            {daily && (
              <p className="f-form__hint">
                This computer’s time, while the app is running. It runs on the last commit, and only
                when the project has no uncommitted edits.
              </p>
            )}
            {editing?.webhook && (
              <p className="f-form__hint">Saving changes will turn off this workflow’s webhook.</p>
            )}
          </>
        )
      }
      onSubmit={() => void save()}
      onCancel={onDone}
    >
      <Title
        value={name}
        placeholder="Name, like Before a pull request"
        max={NAME_LENGTH}
        need
        focus={!editing}
        onChange={setName}
      />
      <WorkflowSteps state={state} steps={steps} onChange={setSteps} />
    </Form>
  )
}
