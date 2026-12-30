/**
 * Settings › Devices: sets up a check or an agent on a computer controlled from here
 * (HeadlessHost.tsx). The projects and the agents to choose from are that computer's own, so the
 * model is typed as it is called there: this computer's model picker knows only its own.
 */
import { useRef, useState } from 'react'
import type { FleetAction, FleetHost, FleetRecipe } from '@harness/contracts'
import { RunningIcon, WarningIcon } from '../icons'
import { Field } from '../Settings'
import { Command, Issue, KIND_NAME, SelectField, useFleetDo, type FleetPeer } from './DevicesParts'
import { argumentsOf } from './DevicesShare'
import { Pick, SettingRow, useInSight } from './parts'

/** What the server's contract takes (FleetConfigureSchema). */
const LONGEST_NAME = 90
const MOST_ARGS = 64
const LONGEST_ARG = 2048
const LONGEST_MINUTES = 180

export function HeadlessForm({
  peer,
  host,
  onDone,
}: {
  peer: FleetPeer
  host: FleetHost
  onDone: () => void
}) {
  const { busy, error, run } = useFleetDo()
  // Only one there can be is filled in. One that went away meanwhile is asked for again.
  const [form, setForm] = useState(() => ({
    projectId: host.projects.length === 1 ? host.projects[0]!.id : '',
    kind: 'check' as FleetRecipe['kind'],
    name: '',
    executable: '',
    args: '',
    provider: host.providers.length === 1 ? host.providers[0]!.id : '',
    model: '',
    minutes: '30',
  }))
  const change = (next: Partial<typeof form>) => setForm({ ...form, ...next })
  const box = useRef<HTMLFormElement>(null)
  useInSight(box)

  const project = host.projects.find((one) => one.id === form.projectId)
  const provider = host.providers.find((one) => one.id === form.provider)
  const name = form.name.trim()
  const executable = form.executable.trim()
  const args = argumentsOf(form.args)
  const model = form.model.trim()
  const minutes = /^\d+$/.test(form.minutes.trim()) ? Number(form.minutes) : 0
  const recipe: FleetRecipe | null =
    form.kind === 'agent'
      ? provider
        ? { kind: 'agent', provider: provider.id, ...(model ? { model } : {}) }
        : null
      : executable && args.length <= MOST_ARGS && args.every((one) => one.length <= LONGEST_ARG)
        ? { kind: 'check', executable, args }
        : null
  const action: FleetAction | null =
    peer.online &&
    project &&
    recipe &&
    name !== '' &&
    name.length <= LONGEST_NAME &&
    minutes >= 1 &&
    minutes <= LONGEST_MINUTES
      ? { op: 'configure', peerId: peer.id, projectId: project.id, name, minutes, recipe }
      : null

  return (
    <form
      ref={box}
      className="yl-set__form"
      aria-label={`Add a check or an agent on ${peer.name}`}
      onSubmit={(e) => {
        e.preventDefault()
        if (action && !busy) run(action, onDone)
      }}
    >
      <SelectField
        label={`Project on ${peer.name}`}
        value={project?.id ?? ''}
        onChange={(projectId) => change({ projectId })}
      >
        {!project && (
          <option value="">
            {host.projects.length === 0 ? 'No project there' : 'Choose a project'}
          </option>
        )}
        {host.projects.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </SelectField>
      <div className="yl-set__form-row">
        <Field
          label="Name"
          value={form.name}
          placeholder={`For example: ${form.kind === 'check' ? 'Unit tests' : 'Review'}`}
          focus
          onChange={(value) => change({ name: value })}
        />
        <SettingRow label="Kind">
          <Pick<FleetRecipe['kind']>
            label="Kind"
            value={form.kind}
            options={[
              { id: 'check', label: KIND_NAME.check },
              { id: 'agent', label: KIND_NAME.agent },
            ]}
            onChange={(kind) => change({ kind })}
          />
        </SettingRow>
      </div>
      {form.kind === 'check' ? (
        <>
          <Field
            label="Program"
            value={form.executable}
            placeholder="For example: pnpm"
            mono
            onChange={(value) => change({ executable: value })}
          />
          <label className="yl-np__field">
            <span className="yl-np__label">Arguments, one per line</span>
            <textarea
              className="yl-np__input"
              data-mono=""
              rows={3}
              value={form.args}
              placeholder={'test\n--run'}
              spellCheck={false}
              onChange={(e) => change({ args: e.target.value })}
            />
          </label>
          {executable && args.length > 0 && <Command executable={executable} args={args} />}
          <p className="yl-set__about f-dev-line">
            Started as it is, without a shell: quotes, pipes and variables have no meaning.
          </p>
        </>
      ) : (
        <>
          <div className="yl-set__form-row">
            <SelectField
              label="Agent"
              value={provider?.id ?? ''}
              onChange={(id) => change({ provider: id, model: '' })}
            >
              {!provider && (
                <option value="">
                  {host.providers.length === 0 ? 'No agent there' : 'Choose an agent'}
                </option>
              )}
              {host.providers.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </SelectField>
            <Field
              label="Model ID, optional"
              value={form.model}
              placeholder="The agent’s default"
              mono
              onChange={(value) => change({ model: value })}
            />
          </div>
          <p className="yl-set__about f-dev-line">
            {host.providers.length === 0
              ? `Install an agent on ${peer.name} and sign in to it there first.`
              : `Uses the agent’s sign-in on ${peer.name}. You write its task each time you run it.`}
          </p>
        </>
      )}
      <Field
        label={`Time limit in minutes, up to ${LONGEST_MINUTES}`}
        value={form.minutes}
        placeholder="30"
        onChange={(value) => change({ minutes: value })}
      />
      <p className="f-dev-warn">
        <WarningIcon size={14} />
        <span>
          A run can execute any code on {peer.name}, as the user who started it there, and nobody
          there is asked first.
        </span>
      </p>
      <Issue text={error} />
      <div className="yl-set__form-row yl-set__form-row--foot">
        <span className="yl-set__about f-dev-line">
          {peer.online ? '' : `${peer.name} is offline.`}
        </span>
        <button
          className="yl-set__btn yl-set__submit"
          data-ink=""
          type="submit"
          disabled={!action || busy !== null}
        >
          {busy && <RunningIcon kind="chase" />}
          Add
        </button>
      </div>
    </form>
  )
}
