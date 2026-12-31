/**
 * Settings › Devices: sets up a check or an agent on a computer controlled from here
 * (HeadlessHost.tsx). The projects and the agents to choose from are that computer's own, so the
 * model is typed as it is called there: this computer's model picker knows only its own.
 */
import { useState } from 'react'
import type { FleetAction, FleetHost, FleetRecipe } from '@harness/contracts'
import { WarningIcon } from '../icons'
import { checkRecipe, wordsOf } from './commandWords'
import { useFleetDo, type FleetPeer } from './DevicesParts'
import { Choice, Form, Line, Title } from './Form'
import { Pick } from './parts'
import { CommandLine, KindChoice, MinutesPick } from './RecipeFields'

/** The longest name the server's contract takes (FleetConfigureSchema). */
const LONGEST_NAME = 90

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
    command: '',
    provider: host.providers.length === 1 ? host.providers[0]!.id : '',
    model: '',
    minutes: 30,
  }))
  const change = (next: Partial<typeof form>) => setForm({ ...form, ...next })

  const project = host.projects.find((one) => one.id === form.projectId)
  const provider = host.providers.find((one) => one.id === form.provider)
  const model = form.model.trim()
  const recipe: FleetRecipe | null =
    form.kind === 'check'
      ? checkRecipe(form.command)
      : provider
        ? { kind: 'agent', provider: provider.id, ...(model ? { model } : {}) }
        : null
  // Until it is given one it goes by what it runs.
  const plain =
    form.kind === 'check'
      ? wordsOf(form.command).words.join(' ')
      : [model, provider?.name].filter(Boolean).join(' · ')
  const name = (form.name.trim() || plain).slice(0, LONGEST_NAME)
  const action: FleetAction | null =
    peer.online && project && recipe && name !== ''
      ? {
          op: 'configure',
          peerId: peer.id,
          projectId: project.id,
          name,
          minutes: form.minutes,
          recipe,
        }
      : null

  return (
    <Form
      name={`Add a check or an agent on ${peer.name}`}
      verb="Add"
      ok={action !== null}
      busy={busy !== null}
      error={error}
      note={
        !peer.online
          ? `${peer.name} is offline.`
          : form.kind === 'check'
            ? undefined
            : host.providers.length === 0
              ? `Install an agent on ${peer.name} and sign in to it there first.`
              : `Uses the agent’s sign-in on ${peer.name}. You write its task each time you run it.`
      }
      choices={
        <>
          {form.kind === 'agent' && (
            <Pick
              label="Agent"
              value={provider?.id ?? ''}
              none={host.providers.length === 0 ? 'No agent there' : 'Choose an agent'}
              disabled={host.providers.length === 0}
              options={host.providers.map((one) => ({ id: one.id, label: one.name }))}
              onChange={(id) => change({ provider: id, model: '' })}
            />
          )}
          <Choice word="in">
            <Pick
              label={`Project on ${peer.name}`}
              value={project?.id ?? ''}
              none={host.projects.length === 0 ? 'No project there' : 'Choose a project'}
              disabled={host.projects.length === 0}
              options={host.projects.map((one) => ({ id: one.id, label: one.name }))}
              onChange={(projectId) => change({ projectId })}
            />
          </Choice>
          <Choice word="up to">
            <MinutesPick value={form.minutes} onChange={(minutes) => change({ minutes })} />
          </Choice>
        </>
      }
      before={
        <p className="f-dev-warn">
          <WarningIcon size={14} />
          <span>
            A run can execute any code on {peer.name}, as the user who started it there, and nobody
            there is asked first.
          </span>
        </p>
      }
      onSubmit={() => action && run(action, onDone)}
      onCancel={onDone}
    >
      <Title
        value={form.name}
        placeholder="Name (optional)"
        max={LONGEST_NAME}
        end={<KindChoice value={form.kind} onChange={(kind) => change({ kind })} />}
        onChange={(value) => change({ name: value })}
      />
      {form.kind === 'check' ? (
        <CommandLine value={form.command} onChange={(command) => change({ command })} />
      ) : (
        <Line
          label="Model ID"
          value={form.model}
          placeholder="The agent’s default"
          mono
          optional
          onChange={(value) => change({ model: value })}
        />
      )}
    </Form>
  )
}
