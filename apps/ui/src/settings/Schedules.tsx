/**
 * Settings › Schedules: chats that start by themselves at a set time. Built from Settings' own
 * sheets, rows, forms and tray, as Phone and Connections are:
 *
 * - Each schedule a row with when it runs next at the end (or Paused), opening downwards to
 *   what it runs (when, project, model, access, steps), what its last run did, and Run now,
 *   Pause or Resume, Edit and Remove (asked first in place). A run with steps says where it
 *   stands, with Go on and End run where it waits for you; one that a webhook starts shows its
 *   address when asked, since that is a secret.
 * - The tray's "New schedule" unfolds the form where it stands: name, prompt, further steps,
 *   project, when (once, every day, chosen weekdays; a date and a time typed, no calendar; or
 *   a webhook), model (the chat box's picker) and access. Full access asks for a confirmation, since nobody is there to
 *   watch the run.
 *
 * The server keeps and runs them, also with no window open (engine/schedules/service.ts).
 */
import { Fold, FoldEach } from '../Fold'
import { Acts } from './Acts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ChatMode,
  ScheduledChat,
  SchedulesState,
  ScheduleStep,
  ScheduleWhen,
} from '@yolren/contracts'
import { agentsNow, useNow } from '../agents'
import { newSetup, runs } from '../chat/outgoing'
import { copyText } from '../clipboard'
import {
  askWebhook,
  continueRun,
  DATE_PATTERN,
  dayName,
  endRun,
  lastText,
  pauseSchedule,
  progressText,
  readSchedules,
  removeSchedule,
  runSchedule,
  runTime,
  saveSchedule,
  showAllSchedules,
  TIME_PATTERN,
  today,
  useSchedules,
  useSchedulesProject,
  WEEK,
  whenText,
} from '../features/schedules/schedules'
import { PlusIcon, RunningIcon } from '../icons'
import { ModelPicker } from '../ModelPicker'
import { modelById, modelKey, defaultModel, parseModelKey } from '../models'
import { ChevronIcon } from '../pages/NavIcons'
import { folderName, PERMISSIONS } from '../places'
import { Field, Heading, Segments } from '../Settings'
import { allProjects, useWorkspace } from '../workspace'
import { useEscapeCloses } from './escape'
import '../styles/features/schedules.css'

const KINDS: { id: ScheduleWhen['kind']; label: string }[] = [
  { id: 'once', label: 'Once' },
  { id: 'daily', label: 'Every day' },
  { id: 'weekdays', label: 'On days' },
  { id: 'webhook', label: 'Webhook' },
]
/** What the server takes after the prompt (SCHEDULE_STEPS_MAX of the server's contracts). */
const MOST_STEPS = 9

const ACCESS = PERMISSIONS.map((one) => ({ id: one.id as ChatMode, label: one.label }))
const accessName = (mode: ChatMode) => ACCESS.find((one) => one.id === mode)?.label ?? mode

/** The model and agent a schedule runs on. `modelById` answers a key the picker doesn't list
    (an agent that's signed out, not installed or hidden) with the default model: that would
    name a model the runs don't use, so such a key is named by its own words. */
export function modelName(agent: string, model: string): string {
  const key = modelKey(agent, model)
  const entry = modelById(key)
  if (entry.id === key && entry.name)
    return `${entry.name}${entry.provider.name ? ` · ${entry.provider.name}` : ''}`
  const source = agentsNow().agents.find((one) => one.id === agent)?.name ?? agent
  return model ? `${model} · ${source}` : source
}

export function Schedules() {
  const schedules = useSchedules()
  const only = useSchedulesProject()
  const { opened } = useWorkspace()
  const [chosen, setEditing] = useState<ScheduledChat | null>(null)
  // One that is removed meanwhile takes its form with it: there is nothing left to save.
  const editing = schedules.list.some((one) => one.id === chosen?.id) ? chosen : null
  /** Counts the openings of the form: one that is still closing is not the next one. */
  const [run, setRun] = useState(0)
  const [adding, setAdding] = useState(false)
  const closeForm = useCallback(() => {
    setAdding(false)
    setEditing(null)
  }, [])
  const formOpen = adding || editing !== null
  useEscapeCloses(formOpen, closeForm)
  if (!schedules.known) {
    const unread = schedules.failed?.action === 'read' ? schedules.failed.error : undefined
    return (
      <>
        <Heading title="Schedules" />
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            {unread ? (
              <div className="yl-set__ask">
                <span>Your schedules could not be read. {unread}</span>
                <button className="yl-set__btn" onClick={readSchedules}>
                  Try again
                </button>
              </div>
            ) : (
              <p className="yl-set__loading">
                <RunningIcon kind="chase" />
                Looking for schedules…
              </p>
            )}
          </div>
        </div>
      </>
    )
  }
  if (!schedules.available) {
    return (
      <>
        <Heading title="Schedules" />
        <p className="yl-set__hint">
          Schedules need the app’s server, which this window doesn’t have.
        </p>
      </>
    )
  }
  const failedHere =
    schedules.failed && !schedules.failed.id && schedules.failed.action !== 'save'
      ? schedules.failed.error
      : undefined
  const failedSave = schedules.failed?.action === 'save' ? schedules.failed.error : undefined
  const onlyName = only
    ? (allProjects(opened).find((one) => one.id === only)?.name ?? only)
    : undefined
  const shown = only ? schedules.list.filter((one) => one.cwd === only) : schedules.list
  return (
    <>
      <Heading title="Schedules" />
      <p className="yl-set__hint">
        A schedule starts a new chat in a project by itself, at a set time or when another program
        calls its webhook, and sends its prompt. The app has to be running then; a run missed while
        it was closed runs when it next starts, if that is within 12 hours.
      </p>
      {onlyName && (
        <div className="yl-set__ask f-sched-wrap">
          <span>Only {onlyName}’s schedules.</span>
          <button className="yl-set__btn" onClick={showAllSchedules}>
            Show all
          </button>
        </div>
      )}
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <FoldEach items={shown} keyOf={(schedule) => schedule.id}>
            {(schedule) => (
              <ScheduleRow
                schedule={schedule}
                busy={schedules.busy?.id === schedule.id ? schedules.busy.action : undefined}
                error={
                  schedules.failed?.id === schedule.id && schedules.failed.action !== 'save'
                    ? schedules.failed.error
                    : undefined
                }
                started={schedules.started?.id === schedule.id}
                address={schedules.webhook?.id === schedule.id ? schedules.webhook.url : undefined}
                onEdit={() => {
                  setRun(run + 1)
                  setAdding(false)
                  setEditing(schedule)
                }}
              />
            )}
          </FoldEach>
          <Fold>{shown.length === 0 && <p className="yl-set__loading">No schedule yet.</p>}</Fold>
        </div>
        <button
          className="yl-set__add"
          aria-expanded={formOpen}
          onClick={() => {
            if (!formOpen) setRun(run + 1)
            setEditing(null)
            setAdding(!formOpen)
          }}
        >
          <span className="yl-set__icon yl-set__plus" data-open={formOpen || undefined}>
            <PlusIcon />
          </span>
          New schedule
        </button>
        <Fold>
          {formOpen && (
            <ScheduleForm
              key={run}
              editing={editing}
              project={only}
              saving={schedules.busy?.action === 'save'}
              failed={failedSave}
              stamp={schedules}
              onDone={closeForm}
            />
          )}
        </Fold>
        <Fold>
          {failedHere && (
            <p className="yl-set__note yl-set__note--error" role="alert">
              {failedHere}
            </p>
          )}
        </Fold>
      </div>
    </>
  )
}

function ScheduleRow({
  schedule,
  busy,
  error,
  started,
  address,
  onEdit,
}: {
  schedule: ScheduledChat
  busy: string | undefined
  error: string | undefined
  started: boolean
  /** Its webhook's address, once asked for. */
  address: string | undefined
  onEdit: () => void
}) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  useEscapeCloses(asking, () => setAsking(false))
  useNow()
  const { opened } = useWorkspace()
  const project = allProjects(opened).find((one) => one.id === schedule.cwd)
  const { progress, steps } = schedule
  const state =
    progress?.state === 'asking'
      ? 'Needs you'
      : schedule.paused
        ? 'Paused'
        : schedule.next !== undefined
          ? `Next ${runTime(schedule.next)}`
          : schedule.when.kind === 'webhook'
            ? 'Webhook'
            : 'Done'
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setAsking(false)
          }}
        >
          <span
            className="yl-set__icon yl-set__status"
            data-status={schedule.paused ? undefined : 'connected'}
          >
            <span className="yl-set__dot" />
          </span>
          <span className="yl-set__name">{schedule.name}</span>
          <span className="yl-set__state">{state}</span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note">
              {whenText(schedule.when)} · {project?.name ?? schedule.cwd}
            </p>
            <p className="yl-set__note">
              {modelName(schedule.agent, schedule.model)} · {accessName(schedule.mode)}
            </p>
            {steps && (
              <p className="yl-set__note">
                Then{' '}
                {steps
                  .map((step) => (step.ask ? `${step.name} (asks first)` : step.name))
                  .join(', ')}
              </p>
            )}
            {progress && (
              <div className="yl-set__ask f-sched-wrap">
                <span>{progressText(progress)}</span>
                {progress.state !== 'running' && (
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    disabled={busy !== undefined}
                    onClick={() => continueRun(schedule.id)}
                  >
                    {progress.state === 'asking' ? 'Go on' : 'Try again'}
                  </button>
                )}
                <button
                  className="yl-set__btn"
                  disabled={busy !== undefined}
                  onClick={() => endRun(schedule.id)}
                >
                  End run
                </button>
              </div>
            )}
            {schedule.when.kind === 'webhook' && (
              <Webhook id={schedule.id} address={address} busy={busy !== undefined} />
            )}
            {schedule.last && <p className="yl-set__note">{lastText(schedule.last)}</p>}
            <Fold>{started && <p className="yl-set__note">Started a new chat.</p>}</Fold>
            <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
            {asking || busy === 'remove' ? (
              <Acts at="asks">
                <span>Remove {schedule.name}? The chats it started stay.</span>
                <button
                  className="yl-set__btn"
                  disabled={busy === 'remove'}
                  onClick={() => setAsking(false)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={busy === 'remove'}
                  onClick={() => removeSchedule(schedule.id)}
                >
                  {busy === 'remove' && <RunningIcon kind="chase" />}
                  Remove
                </button>
              </Acts>
            ) : (
              <Acts at="acts" className="f-sched-wrap">
                <button
                  className="yl-set__btn"
                  disabled={busy !== undefined}
                  onClick={() => runSchedule(schedule.id)}
                >
                  {busy === 'run' && <RunningIcon kind="chase" />}
                  Run now
                </button>
                <button
                  className="yl-set__btn"
                  disabled={busy !== undefined}
                  onClick={() => pauseSchedule(schedule.id, !schedule.paused)}
                >
                  {schedule.paused ? 'Resume' : 'Pause'}
                </button>
                <button className="yl-set__btn" disabled={busy !== undefined} onClick={onEdit}>
                  Edit
                </button>
                <button
                  className="yl-set__btn"
                  disabled={busy !== undefined}
                  onClick={() => setAsking(true)}
                >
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

/** A webhook's address, hidden until asked for: whoever has it can start the schedule. */
function Webhook({
  id,
  address,
  busy,
}: {
  id: string
  address: string | undefined
  busy: boolean
}) {
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [address])
  if (address === undefined)
    return (
      <div className="yl-set__ask f-sched-wrap">
        <span>Programs on this computer start it with a POST to its address.</span>
        <button className="yl-set__btn" disabled={busy} onClick={() => askWebhook(id)}>
          Show address
        </button>
      </div>
    )
  return (
    <div className="f-sched-hook">
      <code className="f-sched-address">{address}</code>
      <div className="yl-set__ask f-sched-wrap">
        <button
          className="yl-set__btn"
          onClick={() => {
            void copyText(address).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button className="yl-set__btn" disabled={busy} onClick={() => askWebhook(id, true)}>
          New address
        </button>
        <span>Anyone with it can start this schedule. A new one ends the old.</span>
      </div>
    </div>
  )
}

function ScheduleForm({
  editing,
  project,
  saving,
  failed,
  stamp,
  onDone,
}: {
  editing: ScheduledChat | null
  /** A new schedule's project, when Schedules shows one project's alone. */
  project: string | undefined
  saving: boolean
  failed: string | undefined
  /** The schedules' state: a new one is the engine's word after a save was sent. */
  stamp: SchedulesState
  onDone: () => void
}) {
  const { opened } = useWorkspace()
  const projects = allProjects(opened)
  const [name, setName] = useState(editing?.name ?? '')
  const [prompt, setPrompt] = useState(editing?.prompt ?? '')
  const [cwd, setCwd] = useState(
    editing?.cwd ??
      (projects.some((one) => one.id === project) ? project : undefined) ??
      projects[0]?.id ??
      '',
  )
  const [kind, setKind] = useState<ScheduleWhen['kind']>(editing?.when.kind ?? 'daily')
  const [date, setDate] = useState(editing?.when.kind === 'once' ? editing.when.date : today())
  const [time, setTime] = useState(
    editing && editing.when.kind !== 'webhook' ? editing.when.time : '09:00',
  )
  // Each keeps a key of its own, so removing one leaves the others' fields alone.
  const [steps, setSteps] = useState<FormStep[]>(() =>
    (editing?.steps ?? []).map((step, key) => ({ ...step, key })),
  )
  const [days, setDays] = useState<number[]>(
    editing?.when.kind === 'weekdays' ? editing.when.days : [1, 2, 3, 4, 5],
  )
  const [model, setModel] = useState(() =>
    editing ? modelKey(editing.agent, editing.model) : defaultModel(),
  )
  const [mode, setMode] = useState<ChatMode>(editing?.mode ?? 'ask')
  const [confirmFull, setConfirmFull] = useState(false)
  const [picking, setPicking] = useState(false)
  const modelButton = useRef<HTMLButtonElement>(null)
  // The form closes once a save it sent is through, and stays with the server's reason when
  // it was refused. Through: the engine has spoken since it was sent, and is no longer saving.
  const [phase, setPhase] = useState<'idle' | 'sent'>('idle')
  const sentWith = useRef<SchedulesState | null>(null)
  useEffect(() => {
    if (phase !== 'sent' || stamp === sentWith.current || saving) return
    if (failed) setPhase('idle')
    else onDone()
  }, [phase, stamp, saving, failed, onDone])

  const when: ScheduleWhen =
    kind === 'once'
      ? { kind, date, time }
      : kind === 'daily'
        ? { kind, time }
        : kind === 'webhook'
          ? { kind }
          : { kind, days, time }
  const timeOk =
    kind === 'webhook' || (TIME_PATTERN.test(time) && (kind !== 'once' || DATE_PATTERN.test(date)))
  const ok =
    name.trim() !== '' &&
    prompt.trim() !== '' &&
    cwd !== '' &&
    timeOk &&
    (kind !== 'weekdays' || days.length > 0) &&
    steps.every((step) => step.name.trim() !== '' && step.prompt.trim() !== '') &&
    (mode !== 'full' || confirmFull) &&
    !saving &&
    phase === 'idle'
  const picked = parseModelKey(model)
  const entry = modelById(model)

  const submit = () => {
    // newSetup puts the default agent in place of one that can't run now; a schedule must
    // never be moved to another agent behind the person's back, so such a model is sent as
    // it is and the save says that no agent is set up to run it.
    const same = editing && model === modelKey(editing.agent, editing.model)
    const setup = same
      ? // Not picked again: its model as it is, listed or not. The effort, tier and account it
        // runs with aren't shown here; the engine keeps them.
        { agent: editing.agent, model: editing.model, effort: '', mode }
      : picked && !runs(model)
        ? { agent: picked.agent, model: picked.model, effort: '', mode }
        : { ...newSetup(model), mode }
    saveSchedule({
      ...(editing ? { id: editing.id } : {}),
      name: name.trim(),
      prompt: prompt.trim(),
      cwd,
      setup,
      when,
      ...(steps.length > 0
        ? {
            steps: steps.map(({ key: _key, ...step }) => ({
              ...step,
              name: step.name.trim(),
              prompt: step.prompt.trim(),
            })),
          }
        : {}),
      ...(mode === 'full' ? { confirmFull: true } : {}),
    })
    sentWith.current = stamp
    setPhase('sent')
  }

  return (
    <form
      className="yl-set__form"
      aria-label={editing ? `Change ${editing.name}` : 'New schedule'}
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) submit()
      }}
    >
      <Field label="Name" value={name} placeholder="Morning review" focus onChange={setName} />
      <label className="yl-np__field">
        <span className="yl-np__label">Prompt</span>
        <textarea
          className="yl-np__input"
          rows={3}
          value={prompt}
          placeholder="Review yesterday’s changes and list what needs a fix."
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      {steps.map((step, index) => (
        <StepFields
          key={step.key}
          step={step}
          number={index + 2}
          onChange={(next) =>
            setSteps(steps.map((one) => (one.key === step.key ? { ...next, key: one.key } : one)))
          }
          onRemove={() => setSteps(steps.filter((one) => one.key !== step.key))}
        />
      ))}
      {steps.length < MOST_STEPS && (
        <div className="yl-set__form-row">
          <button
            type="button"
            className="yl-set__btn"
            onClick={() =>
              setSteps([
                ...steps,
                { key: Math.max(-1, ...steps.map((one) => one.key)) + 1, name: '', prompt: '' },
              ])
            }
          >
            New step
          </button>
          <span className="yl-set__about">
            {steps.length === 0
              ? 'What the run does next, once the prompt’s turn has ended well.'
              : ''}
          </span>
        </div>
      )}
      <label className="yl-np__field">
        <span className="yl-np__label">Project</span>
        <select className="yl-np__input" value={cwd} onChange={(e) => setCwd(e.target.value)}>
          {projects.length === 0 && cwd === '' && <option value="">Open a project first</option>}
          {/* Without its own row the list would show another project than the one saved. */}
          {cwd !== '' && !projects.some((one) => one.id === cwd) && (
            <option value={cwd}>{folderName(cwd)} (removed)</option>
          )}
          {projects.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      <div className="yl-set__form-row f-sched-wrap">
        <Segments value={kind} options={KINDS} onChange={setKind} label="When" />
      </div>
      <Fold>
        {kind === 'weekdays' && (
          <div className="yl-set__form-row f-sched-wrap" role="group" aria-label="Days">
            {WEEK.map((day) => {
              const on = days.includes(day)
              return (
                <button
                  key={day}
                  type="button"
                  className="yl-set__btn"
                  data-ink={on ? '' : undefined}
                  aria-pressed={on}
                  onClick={() =>
                    setDays(on ? days.filter((one) => one !== day) : [...days, day].sort())
                  }
                >
                  {dayName(day)}
                </button>
              )
            })}
          </div>
        )}
      </Fold>
      {kind === 'webhook' ? (
        <p className="yl-set__about">
          Runs when a program on this computer calls the schedule’s address, which you find in its
          row once it is saved. What the program sends goes to the agent along with the prompt.
        </p>
      ) : (
        <div className="yl-set__form-row">
          {kind === 'once' && (
            <Field label="Date" value={date} placeholder="2026-12-18" onChange={setDate} />
          )}
          <Field label="Time" value={time} placeholder="09:00" onChange={setTime} />
        </div>
      )}
      <div className="yl-set__form-row f-sched-wrap">
        <button
          ref={modelButton}
          type="button"
          className="yl-set__btn"
          aria-haspopup="listbox"
          aria-expanded={picking}
          onClick={() => setPicking(!picking)}
        >
          {picked ? modelName(picked.agent, picked.model) : (entry.name ?? 'Choose a model')}
          <ChevronIcon className="yl-dd__chevron" />
        </button>
        <Segments
          value={mode}
          options={ACCESS}
          onChange={(next) => {
            // Full access is confirmed each time it's chosen, never carried over.
            if (next !== mode) setConfirmFull(false)
            setMode(next)
          }}
          label="Access"
        />
      </div>
      <ModelPicker
        open={picking}
        fromKeys={false}
        anchor={modelButton}
        value={model}
        onSelect={(id) => {
          setModel(id)
          setPicking(false)
        }}
        onClose={() => setPicking(false)}
      />
      <Fold>
        {mode === 'full' && (
          <label className="yl-set__form-row">
            <input
              type="checkbox"
              checked={confirmFull}
              onChange={(e) => setConfirmFull(e.target.checked)}
            />
            <span className="yl-set__about">
              Runs may change files and run commands without asking, with nobody watching.
            </span>
          </label>
        )}
      </Fold>
      <Fold>
        {failed && phase === 'idle' && (
          <p className="yl-set__note yl-set__note--error" role="alert">
            {failed}
          </p>
        )}
      </Fold>
      <div className="yl-set__form-row yl-set__form-row--foot">
        <span className="yl-set__about">
          {kind === 'webhook' ? '' : 'Times are this computer’s.'}
        </span>
        <button className="yl-set__btn yl-set__submit" data-ink="" type="submit" disabled={!ok}>
          {saving && <RunningIcon kind="chase" />}
          {editing ? 'Save' : 'Add'}
        </button>
      </div>
    </form>
  )
}

type FormStep = ScheduleStep & { key: number }

/** One further step of a run: its name, what it sends, whose chat it runs in, and whether the
    run waits for you before it. */
function StepFields({
  step,
  number,
  onChange,
  onRemove,
}: {
  step: FormStep
  number: number
  onChange: (step: ScheduleStep) => void
  onRemove: () => void
}) {
  const [picking, setPicking] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const { key: _key, ...plain } = step
  return (
    <div className="f-sched-step" role="group" aria-label={`Step ${number}`}>
      <div className="yl-set__form-row">
        <Field
          label={`Step ${number}`}
          value={step.name}
          placeholder="Fix"
          onChange={(name) => onChange({ ...plain, name })}
        />
        <button type="button" className="yl-set__btn" onClick={onRemove}>
          Remove
        </button>
      </div>
      <label className="yl-np__field">
        <span className="yl-np__label">Prompt</span>
        <textarea
          className="yl-np__input"
          rows={2}
          value={step.prompt}
          placeholder="Fix what you found."
          onChange={(e) => onChange({ ...plain, prompt: e.target.value })}
        />
      </label>
      <div className="yl-set__form-row f-sched-wrap">
        <button
          ref={button}
          type="button"
          className="yl-set__btn"
          aria-haspopup="listbox"
          aria-expanded={picking}
          onClick={() => setPicking(!picking)}
        >
          {step.agent ? `New chat on ${modelName(step.agent, step.model ?? '')}` : 'Same chat'}
          <ChevronIcon className="yl-dd__chevron" />
        </button>
        {step.agent && (
          <button
            type="button"
            className="yl-set__btn"
            onClick={() => {
              const { agent: _agent, model: _model, ...same } = plain
              onChange(same)
            }}
          >
            Use the same chat
          </button>
        )}
        <label className="yl-set__form-row">
          <input
            type="checkbox"
            checked={step.ask === true}
            onChange={(e) => {
              const { ask: _ask, ...rest } = plain
              onChange(e.target.checked ? { ...rest, ask: true } : rest)
            }}
          />
          <span className="yl-set__about">Ask me first</span>
        </label>
      </div>
      <ModelPicker
        open={picking}
        fromKeys={false}
        anchor={button}
        value={step.agent ? modelKey(step.agent, step.model ?? '') : ''}
        onSelect={(id) => {
          const picked = parseModelKey(id)
          if (picked) onChange({ ...plain, agent: picked.agent, model: picked.model })
          setPicking(false)
        }}
        onClose={() => setPicking(false)}
      />
    </div>
  )
}
