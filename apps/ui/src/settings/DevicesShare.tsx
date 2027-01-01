/**
 * Settings › Devices: what this device lets others run. Each share is one named check (a
 * program with its arguments, never a line for a shell) or one agent, for one linked device,
 * in one project. The tray's form asks for all of them; a device or a project is only filled
 * in when there is no other to mean. Starting without asking is off until chosen, and is
 * asked for again when the device, the project or the kind changes.
 *
 * The same form sets up what only this device runs for itself (DevicesLocal.tsx). That is no
 * permission for anybody, so it asks for no device and offers no "without asking".
 */
import { useState } from 'react'
import type { Agent } from '@yolren/contracts'
import type { FleetRecipe, FleetShare, FleetState } from '@harness/contracts'
import { useAgents } from '../agents'
import { parseSourceId, sourceId } from '../engine/core/sources'
import { Fold, FoldEach } from '../Fold'
import { AgentsIcon, RunningIcon, TaskDoneIcon, WarningIcon } from '../icons'
import { parseModelKey, usable } from '../models'
import { ChevronIcon } from '../pages/NavIcons'
import { folderName } from '../places'
import { Heading } from '../Settings'
import { checkRecipe, wordsOf } from './commandWords'
import { Command, Issue, KIND_NAME, LOCAL, useFleetDo } from './DevicesParts'
import { useEscapeCloses } from './escape'
import { AddRow, Choice, Form, Title } from './Form'
import { ModelChoice } from './ModelChoice'
import { Pick } from './parts'
import { CommandLine, KindChoice, MinutesPick } from './RecipeFields'

type AgentRecipe = Extract<FleetRecipe, { kind: 'agent' }>

/** The longest name the server's contract takes (FleetShareSchema). */
const LONGEST_NAME = 90

/** A model picker's key as a recipe: a provider, one of its agents, or an API connection. */
export function agentRecipe(key: string): AgentRecipe | null {
  const picked = parseModelKey(key)
  const source = picked && parseSourceId(picked.agent)
  if (!source) return null
  return {
    kind: 'agent',
    provider: source.provider,
    ...(source.agent ? { agent: source.agent } : {}),
    ...(source.connectionId ? { connectionId: source.connectionId } : {}),
    ...(picked.model ? { model: picked.model } : {}),
  }
}

const sourceOf = ({ provider, agent, connectionId }: AgentRecipe) =>
  sourceId({
    provider,
    ...(agent ? { agent } : {}),
    ...(connectionId ? { connectionId } : {}),
  })

/** "GPT-5.5 · Codex"; an agent this device no longer lists goes by its own words. */
function recipeName(agents: readonly Agent[], recipe: AgentRecipe): string {
  const source = sourceOf(recipe)
  const agent = agents.find((one) => one.id === source)
  const name = agent?.name ?? source
  if (!recipe.model) return name
  const model = agent?.models?.find((one) => one.id === recipe.model)
  return `${model?.name ?? recipe.model} · ${name}`
}

/** What a check or an agent runs, in an open row. */
export function RecipeLine({ recipe }: { recipe: FleetRecipe }) {
  const { agents } = useAgents()
  return recipe.kind === 'check' ? (
    <Command executable={recipe.executable} args={recipe.args} />
  ) : (
    <p className="yl-set__note">{recipeName(agents, recipe)}, on this computer’s own sign-in</p>
  )
}

export function Shares({
  fleet,
  asked,
  onAsk,
}: {
  fleet: FleetState
  /** The form is open: for the device it was opened from, or none yet. */
  asked: { peerId?: string } | null
  onAsk: (asked: { peerId?: string } | null) => void
}) {
  const incoming = fleet.peers.filter((peer) => peer.direction === 'incoming')
  const shares = fleet.shares.filter((share) => share.peerId !== LOCAL)
  const open = asked !== null && incoming.length > 0
  const close = () => onAsk(null)
  useEscapeCloses(open, close)
  return (
    <>
      <Heading title="Shared from this computer" />
      <p className="yl-set__hint">A linked computer can run only what is listed here for it.</p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <FoldEach items={shares} keyOf={(share) => share.id}>
            {(share) => (
              <ShareRow
                share={share}
                peer={incoming.find((peer) => peer.id === share.peerId)?.name}
                project={fleet.projects.find((one) => one.path === share.projectPath)?.name}
              />
            )}
          </FoldEach>
        </div>
        <AddRow
          label="Share a check or an agent"
          end={
            incoming.length === 0
              ? 'Link a computer first'
              : shares.length === 0 && 'Nothing shared'
          }
          open={open}
          disabled={incoming.length === 0}
          onOpen={() => onAsk({})}
        >
          <ShareForm
            key={asked?.peerId ?? ''}
            fleet={fleet}
            peerId={asked?.peerId}
            onDone={close}
          />
        </AddRow>
      </div>
    </>
  )
}

function ShareRow({
  share,
  peer,
  project,
}: {
  share: FleetShare
  peer: string | undefined
  project: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const { busy, error, run } = useFleetDo()
  const { recipe } = share
  const device = peer ?? 'a computer that is no longer linked'
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button className="yl-set__row" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="yl-set__icon">
            {recipe.kind === 'check' ? <TaskDoneIcon /> : <AgentsIcon />}
          </span>
          <span className="yl-set__name" title={share.name}>
            {share.name}
          </span>
          <span className="yl-set__tag">{KIND_NAME[recipe.kind]}</span>
          <span
            // The device's name gives way. Whether it asks somebody is never what is cut.
            className="yl-set__state f-dev-asks"
            data-high={share.autoApprove || undefined}
            title={`For ${device}`}
          >
            <span className="yl-set__state-text">
              {share.autoApprove ? 'Starts by itself' : 'Asks here first'} · {peer ?? 'Not linked'}
            </span>
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <RecipeLine recipe={recipe} />
            <p className="yl-set__note">
              For {device}, in {project ?? folderName(share.projectPath)}, up to {share.minutes} min
              a run.
              {share.autoApprove && ' Its runs start here without asking you.'}
            </p>
            <Issue text={error} />
            <div className="yl-set__ask">
              <button
                className="yl-set__btn"
                disabled={busy !== null}
                onClick={() => run({ op: 'unshare', id: share.id })}
              >
                {busy && <RunningIcon kind="chase" />}
                Stop sharing
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ShareForm({
  fleet,
  peerId,
  onDone,
}: {
  fleet: FleetState
  /** The device it was opened from, if any. LOCAL: for this one alone, shared with nobody. */
  peerId: string | undefined
  onDone: () => void
}) {
  const { busy, error, run } = useFleetDo()
  const { agents, known, complete } = useAgents()
  const here = peerId === LOCAL
  const incoming = fleet.peers.filter((peer) => peer.direction === 'incoming')
  // Only one there can be is filled in: a permission is never given to a device, or in a
  // project, that nobody chose. One that went away while the form was open is asked for again.
  const [form, setForm] = useState(() => ({
    peerId: peerId ?? (incoming.length === 1 ? incoming[0]!.id : ''),
    projectPath: fleet.projects.length === 1 ? fleet.projects[0]!.path : '',
    kind: 'check' as FleetRecipe['kind'],
    name: '',
    command: '',
    model: '',
    minutes: 30,
    autoApprove: false,
  }))
  const change = (next: Partial<typeof form>) => setForm({ ...form, ...next })

  const peer = incoming.find((one) => one.id === form.peerId)
  const device = here ? LOCAL : peer?.id
  const project = fleet.projects.find((one) => one.path === form.projectPath)
  const first = usable(agents, known, complete)[0]?.models
  const model = form.model || (first?.find((one) => one.default) ?? first?.[0])?.id || ''
  const agent = agentRecipe(model)
  const recipe: FleetRecipe | null =
    form.kind === 'check'
      ? checkRecipe(form.command)
      : agent && (!agent.connectionId || agent.model)
        ? agent
        : null
  // Until it is given one it goes by what it runs.
  const plain =
    form.kind === 'check'
      ? wordsOf(form.command).words.join(' ')
      : agent
        ? recipeName(agents, agent)
        : ''
  const name = (form.name.trim() || plain).slice(0, LONGEST_NAME)
  const share: Omit<FleetShare, 'id'> | null =
    device && project && recipe && name !== ''
      ? {
          name,
          peerId: device,
          projectPath: project.path,
          recipe,
          minutes: form.minutes,
          // Nobody else can start it here, so there is no second person to ask: a workflow's own
          // "Ask me first" is the question.
          autoApprove: here || form.autoApprove,
        }
      : null

  return (
    <Form
      name={here ? 'Add a check or an agent' : 'Share a check or an agent'}
      verb={here ? 'Add' : 'Share'}
      ok={share !== null}
      busy={busy !== null}
      error={error}
      note={
        form.kind === 'agent'
          ? 'Uses the sign-ins and API keys saved on this computer. They stay here.'
          : here && 'No other computer can start it.'
      }
      choices={
        <>
          {form.kind === 'agent' && (
            <ModelChoice
              value={model}
              name={agent ? recipeName(agents, agent) : 'Choose a model'}
              onSelect={(id) => change({ model: id, autoApprove: false })}
            />
          )}
          {!here && (
            <Choice word="for">
              <Pick
                label="Computer"
                value={peer ? form.peerId : ''}
                none="Choose a computer"
                options={incoming.map((one) => ({ id: one.id, label: one.name }))}
                onChange={(id) => change({ peerId: id, autoApprove: false })}
              />
            </Choice>
          )}
          <Choice word="in">
            <Pick
              label="Project"
              value={project ? form.projectPath : ''}
              none={fleet.projects.length === 0 ? 'Open a project first' : 'Choose a project'}
              disabled={fleet.projects.length === 0}
              options={fleet.projects.map((one) => ({ id: one.path, label: one.name }))}
              onChange={(path) => change({ projectPath: path, autoApprove: false })}
            />
          </Choice>
          <Choice word="up to">
            <MinutesPick value={form.minutes} onChange={(minutes) => change({ minutes })} />
          </Choice>
          {!here && (
            <Pick
              label="Its runs"
              value={form.autoApprove ? 'auto' : 'ask'}
              width={280}
              options={[
                { id: 'ask', label: 'Ask me here first', detail: 'Each run waits for your OK' },
                {
                  id: 'auto',
                  label: 'Start by themselves',
                  detail: 'Also with nobody here to stop them',
                },
              ]}
              onChange={(how) => change({ autoApprove: how === 'auto' })}
            />
          )}
        </>
      }
      before={
        <>
          <p className="f-dev-warn">
            <WarningIcon size={14} />
            <span>
              {here
                ? 'A run can execute any code in the project on this computer, as you. A workflow starts it without asking, unless its step asks you first.'
                : 'A run can execute any code in the project on this computer, as you, including changes the other one sends. Share only with a computer you trust.'}
            </span>
          </p>
          <Fold>
            {form.autoApprove && (
              <p className="f-dev-warn" role="status">
                <WarningIcon size={14} />
                <span>
                  {peer?.name ?? 'The computer'} can then run this at any time, with nobody here to
                  stop it first.
                </span>
              </p>
            )}
          </Fold>
        </>
      }
      onSubmit={() => share && run({ op: 'share', share }, onDone)}
      onCancel={onDone}
    >
      <Title
        value={form.name}
        placeholder="Name (optional)"
        max={LONGEST_NAME}
        end={
          <KindChoice value={form.kind} onChange={(kind) => change({ kind, autoApprove: false })} />
        }
        onChange={(value) => change({ name: value })}
      />
      {form.kind === 'check' && (
        <CommandLine value={form.command} onChange={(command) => change({ command })} />
      )}
    </Form>
  )
}
