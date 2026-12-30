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
import { useRef, useState } from 'react'
import type { Agent } from '@yolren/contracts'
import type { FleetRecipe, FleetShare, FleetState } from '@harness/contracts'
import { useAgents } from '../agents'
import { parseSourceId, sourceId } from '../engine/core/sources'
import { Fold, FoldEach } from '../Fold'
import { AgentsIcon, PlusIcon, RunningIcon, TaskDoneIcon, WarningIcon } from '../icons'
import { ModelPicker } from '../ModelPicker'
import { modelKey, parseModelKey, usable } from '../models'
import { ChevronIcon } from '../pages/NavIcons'
import { folderName } from '../places'
import { Field, Heading, Toggle } from '../Settings'
import { Command, Issue, KIND_NAME, LOCAL, SelectField, useFleetDo } from './DevicesParts'
import { Arrows, Pick, SettingRow, useInSight } from './parts'
import { useEscapeCloses } from './escape'

type AgentRecipe = Extract<FleetRecipe, { kind: 'agent' }>

/** What the server's contract takes (FleetShareSchema). */
const MOST_ARGS = 64
const LONGEST_ARG = 2048
const LONGEST_MINUTES = 180

/** One argument a line, as typed; empty lines are left out. */
export const argumentsOf = (text: string) => text.split(/\r?\n/).filter((line) => line !== '')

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
    <p className="yl-set__note">{recipeName(agents, recipe)}, on this device’s own sign-in</p>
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
      <Heading title="Shared from this device" />
      <p className="yl-set__hint">A linked device can run only what is listed here for it.</p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Fold>
            {shares.length === 0 && <p className="yl-set__loading">Nothing is shared.</p>}
          </Fold>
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
        <button
          className="yl-set__add"
          aria-expanded={open}
          disabled={incoming.length === 0}
          onClick={() => onAsk(open ? null : {})}
        >
          <span className="yl-set__icon yl-set__plus" data-open={open || undefined}>
            <PlusIcon />
          </span>
          Share a check or an agent
          {incoming.length === 0 && <span className="yl-set__end">Link a device first</span>}
        </button>
        <Fold>
          {open && (
            <ShareForm
              key={asked.peerId ?? ''}
              fleet={fleet}
              peerId={asked.peerId}
              onDone={close}
            />
          )}
        </Fold>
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
  const device = peer ?? 'a device that is no longer linked'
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
            className="yl-set__state"
            data-high={share.autoApprove || undefined}
            // That it asks nobody is never what is cut.
            data-whole={share.autoApprove || undefined}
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
    executable: '',
    args: '',
    model: '',
    minutes: '30',
    autoApprove: false,
  }))
  const change = (next: Partial<typeof form>) => setForm({ ...form, ...next })
  const [picking, setPicking] = useState(false)
  const modelButton = useRef<HTMLButtonElement>(null)
  // It may have been asked for from a row further up ("Share with it…").
  const box = useRef<HTMLFormElement>(null)
  useInSight(box)

  const peer = incoming.find((one) => one.id === form.peerId)
  const device = here ? LOCAL : peer?.id
  const project = fleet.projects.find((one) => one.path === form.projectPath)
  const first = usable(agents, known, complete)[0]?.models
  const model = form.model || (first?.find((one) => one.default) ?? first?.[0])?.id || ''
  const args = argumentsOf(form.args)
  const minutes = /^\d+$/.test(form.minutes.trim()) ? Number(form.minutes) : 0
  const agent = agentRecipe(model)
  const recipe: FleetRecipe | null =
    form.kind === 'agent'
      ? agent && (!agent.connectionId || agent.model)
        ? agent
        : null
      : form.executable.trim() &&
          args.length <= MOST_ARGS &&
          args.every((one) => one.length <= LONGEST_ARG)
        ? { kind: 'check', executable: form.executable.trim(), args }
        : null
  const name = form.name.trim()
  const share: Omit<FleetShare, 'id'> | null =
    device &&
    project &&
    recipe &&
    name !== '' &&
    name.length <= 90 &&
    minutes >= 1 &&
    minutes <= LONGEST_MINUTES
      ? {
          name,
          peerId: device,
          projectPath: project.path,
          recipe,
          minutes,
          // Nobody else can start it here, so there is no second person to ask: a workflow's own
          // "Ask me first" is the question.
          autoApprove: here || form.autoApprove,
        }
      : null

  return (
    <form
      ref={box}
      className="yl-set__form"
      aria-label={here ? 'Add a check or an agent' : 'Share a check or an agent'}
      onSubmit={(e) => {
        e.preventDefault()
        if (share && !busy) run({ op: 'share', share }, onDone)
      }}
    >
      <div className="yl-set__form-row">
        {!here && (
          <SelectField
            label="Device"
            value={peer ? form.peerId : ''}
            onChange={(id) => change({ peerId: id, autoApprove: false })}
          >
            {!peer && <option value="">Choose a device</option>}
            {incoming.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField
          label="Project"
          value={project ? form.projectPath : ''}
          onChange={(path) => change({ projectPath: path, autoApprove: false })}
        >
          {!project && (
            <option value="">
              {fleet.projects.length === 0 ? 'Open a project first' : 'Choose a project'}
            </option>
          )}
          {fleet.projects.map((one) => (
            <option key={one.path} value={one.path}>
              {one.name}
            </option>
          ))}
        </SelectField>
      </div>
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
            onChange={(kind) => change({ kind, autoApprove: false })}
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
            onChange={(executable) => change({ executable })}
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
          {form.executable.trim() && args.length > 0 && (
            <Command executable={form.executable.trim()} args={args} />
          )}
          <p className="yl-set__about f-dev-line">
            Started as it is, without a shell: quotes, pipes and variables have no meaning.
          </p>
        </>
      ) : (
        <>
          <SettingRow label="Model">
            <button
              ref={modelButton}
              type="button"
              className="yl-set__btn yl-set__pick"
              aria-haspopup="listbox"
              aria-expanded={picking}
              onClick={() => setPicking(!picking)}
            >
              <span>{agent ? recipeName(agents, agent) : 'Choose a model'}</span>
              <Arrows />
            </button>
          </SettingRow>
          <p className="yl-set__about f-dev-line">
            Uses the sign-ins and API keys saved on this device. They stay here.
          </p>
          <ModelPicker
            open={picking}
            fromKeys={false}
            anchor={modelButton}
            value={model || modelKey('', '')}
            onSelect={(id) => {
              change({ model: id, autoApprove: false })
              setPicking(false)
            }}
            onClose={() => setPicking(false)}
          />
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
          {here
            ? 'A run can execute any code in the project on this computer, as you. A workflow starts it without asking, unless its step has “Ask me first” on.'
            : 'A run can execute any code in the project on this computer, as you, including changes the other device sends. Share only with a device you trust.'}
        </span>
      </p>
      {!here && (
        <Toggle
          label="Start its runs without asking me here"
          on={form.autoApprove}
          onChange={(autoApprove) => change({ autoApprove })}
        />
      )}
      <Fold>
        {form.autoApprove && (
          <p className="f-dev-warn" role="status">
            <WarningIcon size={14} />
            <span>
              {peer?.name ?? 'The device'} can then run this at any time, with nobody here to stop
              it first.
            </span>
          </p>
        )}
      </Fold>
      <Issue text={error} />
      <div className="yl-set__form-row yl-set__form-row--foot">
        <span className="yl-set__about f-dev-line">
          {here
            ? 'No other device can start it.'
            : form.autoApprove
              ? ''
              : 'Each run waits for your OK here.'}
        </span>
        <button
          className="yl-set__btn yl-set__submit"
          data-ink=""
          type="submit"
          disabled={!share || busy !== null}
        >
          {busy && <RunningIcon kind="chase" />}
          {here ? 'Add' : 'Share'}
        </button>
      </div>
    </form>
  )
}
