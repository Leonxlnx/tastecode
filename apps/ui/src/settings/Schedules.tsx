/**
 * Settings › Schedules: chats that start by themselves at a set time. Built from Settings' own
 * sheets, rows, forms and tray, as Phone and Connections are:
 *
 * - Each schedule a row with when it runs next at the end (or Paused), opening downwards to
 *   what it runs (when, project, model, access, steps), what its last run did, and Run now,
 *   Pause or Resume, Edit and Remove (asked first in place). A run with steps says where it
 *   stands, with Go on and End run where it waits for you; one that a webhook starts shows its
 *   address when asked, since that is a secret.
 * - "New schedule" turns into the form to write one on (Form.tsx): what to do, and under it how
 *   often, when, in which project, with which model and mode, as one sentence of small buttons.
 *   It goes by its first words until it is given a name. Further steps are there when asked for.
 *   Full access asks for a confirmation, since nobody is there to watch the run.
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
import { agentsNow, useAgents, useNow } from '../agents'
import { newSetup, runs } from '../chat/outgoing'
import { useSummary } from '../chat/store'
import { copyText } from '../clipboard'
import {
  askWebhook,
  continueRun,
  DATE_PATTERN,
  dayName,
  endRun,
  hourText,
  inOrder,
  lastText,
  nameOf,
  pauseSchedule,
  progressText,
  readSchedules,
  removeSchedule,
  runSchedule,
  saveSchedule,
  showAllSchedules,
  TIME_PATTERN,
  today,
  useSchedules,
  useSchedulesProject,
  WEEK,
  whenText,
} from '../features/schedules/schedules'
import { PlusIcon, RunningIcon, TrashIcon } from '../icons'
import { ModelPicker } from '../ModelPicker'
import { modelById, modelKey, defaultModel, parseModelKey } from '../models'
import { ChevronIcon } from '../pages/NavIcons'
import { folderName, PERMISSIONS } from '../places'
import { PageTop, Toggle } from '../Settings'
import { createStill } from '../features/sidebar/still'
import { Tip } from '../Tip'
import { dayAndTime } from '../when'
import { allProjects, useWorkspace } from '../workspace'
import { whenCut } from './cut'
import { useEscapeCloses } from './escape'
import { AddRow, Choice, Form, InPlace, Text, Title, When } from './Form'
import { ModelChoice } from './ModelChoice'
import { GoSign, Pick, Sign } from './parts'
import { ClockIcon } from './RowIcons'
import '../styles/features/schedules.css'

type Repeat = 'daily' | 'work' | 'some' | 'once' | 'webhook'
const REPEATS: { id: Repeat; label: string }[] = [
  { id: 'daily', label: 'Every day' },
  { id: 'work', label: 'Weekdays' },
  { id: 'some', label: 'Some days' },
  { id: 'once', label: 'Once' },
  { id: 'webhook', label: 'When a program asks' },
]
const WORK = [1, 2, 3, 4, 5]
const repeatOf = (when: ScheduleWhen | undefined): Repeat =>
  when?.kind === 'weekdays'
    ? when.days.join() === WORK.join()
      ? 'work'
      : 'some'
    : (when?.kind ?? 'daily')
/** What the server takes after the prompt (SCHEDULE_STEPS_MAX of the server's contracts). */
const MOST_STEPS = 9
/** The longest name and the longest prompt it takes (ScheduleSetupFields). */
const LONGEST_NAME = 120
const LONGEST_PROMPT = 20_000

const ACCESS = PERMISSIONS.map(({ id, label, detail }) => ({ id: id as ChatMode, label, detail }))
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

/** What a schedule is good for, ready to be added: pressed, the form comes up filled in. */
type Start = {
  title: string
  about: string
  prompt: string
  repeat: Repeat
  days?: number[]
  time: string
}
const STARTS: Start[] = [
  {
    title: 'Morning check',
    about: `Weekdays at ${hourText('09:00')}. What changed and what needs you`,
    prompt: 'Look at new issues, pull requests and failed checks, and tell me what needs me today.',
    repeat: 'work',
    time: '09:00',
  },
  {
    title: 'Fresh packages',
    about: `Mondays at ${hourText('10:00')}. Updates them, then runs the tests`,
    prompt: 'Update the packages, run the tests and fix what breaks.',
    repeat: 'some',
    days: [1],
    time: '10:00',
  },
  {
    title: 'Week in short',
    about: `Fridays at ${hourText('16:00')}. What got done, in plain words`,
    prompt: 'Sum up what changed in this project this week, in plain words.',
    repeat: 'some',
    days: [5],
    time: '16:00',
  },
]

/** The rows' places while someone is at them: one that is paused or run would go to its new place
    from under the pointer, and the next press would meet another one. */
const still = createStill<string[]>()
const useHeldOrder = still.useHeld
/** One made meanwhile comes last, next to the form it was made in. */
const heldAt = (held: string[], one: ScheduledChat) => {
  const at = held.indexOf(one.id)
  return at < 0 ? held.length : at
}

export function Schedules() {
  const schedules = useSchedules()
  const held = useHeldOrder()
  const only = useSchedulesProject()
  const { opened } = useWorkspace()
  const [chosen, setEditing] = useState<ScheduledChat | null>(null)
  // One that is removed meanwhile takes its form with it: there is nothing left to save.
  const editing = schedules.list.some((one) => one.id === chosen?.id) ? chosen : null
  /** Counts the openings of the form: one that is still closing is not the next one. */
  const [run, setRun] = useState(0)
  const [adding, setAdding] = useState(false)
  const [start, setStart] = useState<Start>()
  const closeForm = useCallback(() => {
    setAdding(false)
    setEditing(null)
  }, [])
  const change = (schedule: ScheduledChat) => {
    setRun(run + 1)
    setAdding(false)
    setEditing(schedule)
  }
  const add = (from?: Start) => {
    setRun(run + 1)
    setEditing(null)
    setStart(from)
    setAdding(true)
  }
  const formOpen = adding || editing !== null
  useEscapeCloses(formOpen, closeForm)
  if (!schedules.known) {
    const unread = schedules.failed?.action === 'read' ? schedules.failed.error : undefined
    return (
      <>
        <PageTop title="Schedules" />
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            {unread ? (
              <div className="yl-set__ask f-sched-unread" role="alert">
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
        <PageTop title="Schedules" />
        <p className="yl-set__hint">Schedules work in the desktop app only.</p>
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
  const sorted = inOrder(only ? schedules.list.filter((one) => one.cwd === only) : schedules.list)
  const shown = held ? sorted.toSorted((a, b) => heldAt(held, a) - heldAt(held, b)) : sorted
  const atRows = () => {
    still.stir()
    still.hold(() => shown.map((one) => one.id))
  }
  const form = (
    <ScheduleForm
      key={run}
      editing={editing}
      start={start}
      project={only}
      saving={schedules.busy?.action === 'save'}
      failed={failedSave}
      stamp={schedules}
      onDone={closeForm}
    />
  )
  return (
    <>
      <PageTop title="Schedules" />
      {onlyName && (
        <div className="yl-set__ask f-sched-wrap">
          <span>Only {onlyName}’s schedules.</span>
          <button className="yl-set__btn" onClick={showAllSchedules}>
            Show all
          </button>
        </div>
      )}
      <div className="yl-set__sheet">
        <div
          className="yl-set__card"
          onPointerMove={atRows}
          onPointerLeave={still.leave}
          onKeyDownCapture={atRows}
        >
          <FoldEach items={shown} keyOf={(schedule) => schedule.id}>
            {(schedule) => (
              <InPlace form={editing?.id === schedule.id && form}>
                <ScheduleRow
                  schedule={schedule}
                  busy={schedules.busy?.id === schedule.id ? schedules.busy.action : undefined}
                  error={
                    schedules.failed?.id === schedule.id && schedules.failed.action !== 'save'
                      ? schedules.failed.error
                      : undefined
                  }
                  started={schedules.started?.id === schedule.id}
                  address={
                    schedules.webhook?.id === schedule.id ? schedules.webhook.url : undefined
                  }
                  onEdit={() => change(schedule)}
                />
              </InPlace>
            )}
          </FoldEach>
          <Fold>
            {shown.length === 0 && !formOpen && (
              <>
                <div className="f-sched-first">
                  <b>Nothing scheduled</b>
                  <span>
                    A schedule starts a chat by itself. These are only ideas: pick one to change and
                    add it, or write your own.
                  </span>
                </div>
                {STARTS.map((one) => (
                  <button
                    key={one.title}
                    type="button"
                    className="f-set__go"
                    data-big=""
                    onClick={() => add(one)}
                  >
                    <Sign>
                      <ClockIcon />
                    </Sign>
                    <span className="yl-set__words">
                      <span className="yl-set__label">{one.title}</span>
                      <span className="yl-set__about">{one.about}</span>
                    </span>
                    <span className="f-set__go-end" aria-hidden>
                      Use this idea
                    </span>
                    <GoSign />
                  </button>
                ))}
              </>
            )}
          </Fold>
        </div>
        <AddRow
          label={shown.length === 0 && !formOpen ? 'Write your own' : 'New schedule'}
          open={adding}
          onOpen={() => add()}
        >
          {form}
        </AddRow>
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
  const now = useNow()
  const { opened } = useWorkspace()
  const project = allProjects(opened).find((one) => one.id === schedule.cwd)
  const { progress, steps } = schedule
  /** One without steps has no `progress`: the chat it started last says whether that is at work,
      until its run is over and the chat is the person's. */
  const { last } = schedule
  const chat = useSummary(last?.outcome === 'started' && !last.over ? last.chat : null)?.state
  const works = chat === 'running' || chat === 'waiting'
  /** Its one time has come: nothing more does, and there is nothing to pause. */
  const over = !schedule.paused && schedule.next === undefined && schedule.when.kind === 'once'
  const state =
    progress?.state === 'asking'
      ? 'Needs you'
      : progress?.state === 'stopped'
        ? 'Stopped'
        : schedule.paused
          ? 'Paused'
          : schedule.next !== undefined
            ? `Next ${dayAndTime(schedule.next, now)}`
            : chat === 'waiting'
              ? 'Needs you'
              : progress || works
                ? 'Running'
                : schedule.when.kind === 'webhook'
                  ? 'Started by a program'
                  : last?.outcome === 'skipped'
                    ? 'Didn’t run'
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
            data-status={schedule.paused || (over && !progress && !works) ? undefined : 'connected'}
          >
            <span className="yl-set__dot" />
          </span>
          <span className="yl-set__name" {...whenCut(schedule.name)}>
            {schedule.name}
          </span>
          <span className="yl-set__state" data-high={state === 'Needs you' || undefined}>
            {state}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="f-sched-says">
              {whenText(schedule.when)} in {project?.name ?? folderName(schedule.cwd)}, with{' '}
              {modelName(schedule.agent, schedule.model)}. {accessName(schedule.mode)}.
            </p>
            {steps ? (
              <ol className="f-sched-steps">
                <li>{schedule.prompt}</li>
                {steps.map((step, at) => (
                  <li key={at}>
                    {step.prompt}
                    {(step.ask || step.agent) && (
                      <span>
                        {[
                          ...(step.ask ? ['Asks you first'] : []),
                          ...(step.agent
                            ? [`In a new chat with ${modelName(step.agent, step.model ?? '')}`]
                            : []),
                        ].join(' · ')}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="f-sched-words">{schedule.prompt}</p>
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
            {schedule.last && <p className="yl-set__note">{lastText(schedule.last, now)}</p>}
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
                {!over && (
                  <button
                    className="yl-set__btn"
                    disabled={busy !== undefined}
                    onClick={() => pauseSchedule(schedule.id, !schedule.paused)}
                  >
                    {schedule.paused ? 'Resume' : 'Pause'}
                  </button>
                )}
                <button
                  className="yl-set__btn"
                  disabled={busy !== undefined}
                  onClick={() => {
                    // The form says all that the row did.
                    setOpen(false)
                    onEdit()
                  }}
                >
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
        <span>A program on this computer starts it by sending a POST to its address.</span>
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
        <span>Whoever has it can start this schedule. A new address ends the old one.</span>
      </div>
    </div>
  )
}

function ScheduleForm({
  editing,
  start,
  project,
  saving,
  failed,
  stamp,
  onDone,
}: {
  editing: ScheduledChat | null
  /** What a new one is filled in with. */
  start?: Start | undefined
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
  const [prompt, setPrompt] = useState(editing?.prompt ?? start?.prompt ?? '')
  const [cwd, setCwd] = useState(
    editing?.cwd ??
      (projects.some((one) => one.id === project) ? project : undefined) ??
      projects[0]?.id ??
      '',
  )
  const [repeat, setRepeat] = useState<Repeat>(
    editing ? repeatOf(editing.when) : (start?.repeat ?? 'daily'),
  )
  const [date, setDate] = useState(editing?.when.kind === 'once' ? editing.when.date : today())
  const [time, setTime] = useState(
    editing && editing.when.kind !== 'webhook' ? editing.when.time : (start?.time ?? '09:00'),
  )
  // Each keeps a key of its own, so removing one leaves the others' fields alone.
  const [steps, setSteps] = useState<FormStep[]>(() =>
    (editing?.steps ?? []).map((step, key) => ({ ...step, key })),
  )
  const [days, setDays] = useState<number[]>(
    editing?.when.kind === 'weekdays' ? editing.when.days : (start?.days ?? WORK),
  )
  // Until one is picked it is the default, which there is none of before the agents are known.
  useAgents()
  const [own, setModel] = useState(editing ? modelKey(editing.agent, editing.model) : null)
  const model = own ?? defaultModel()
  const [mode, setMode] = useState<ChatMode>(editing?.mode ?? 'ask')
  const [confirmFull, setConfirmFull] = useState(false)
  // The form closes once a save it sent is through, and stays with the server's reason when
  // it was refused. Through: the engine has spoken since it was sent, and is no longer saving.
  const [phase, setPhase] = useState<'idle' | 'sent' | 'refused'>('idle')
  const sentWith = useRef<SchedulesState | null>(null)
  const [sent, setSent] = useState('')
  useEffect(() => {
    if (phase !== 'sent' || stamp === sentWith.current || saving) return
    if (failed) setPhase('refused')
    else onDone()
  }, [phase, stamp, saving, failed, onDone])

  const when: ScheduleWhen =
    repeat === 'once'
      ? { kind: 'once', date, time }
      : repeat === 'daily'
        ? { kind: 'daily', time }
        : repeat === 'webhook'
          ? { kind: 'webhook' }
          : { kind: 'weekdays', days: repeat === 'work' ? WORK : days, time }
  const timeOk =
    repeat === 'webhook' ||
    (TIME_PATTERN.test(time) && (repeat !== 'once' || DATE_PATTERN.test(date)))
  const long = [prompt, ...steps.map((step) => step.prompt)].some(
    (words) => words.trim().length > LONGEST_PROMPT,
  )
  const ok =
    prompt.trim() !== '' &&
    !long &&
    cwd !== '' &&
    timeOk &&
    (repeat !== 'some' || days.length > 0) &&
    steps.every((step) => step.prompt.trim() !== '') &&
    (mode !== 'full' || confirmFull)
  const picked = parseModelKey(model)
  const entry = modelById(model)
  const chosenModel = picked
    ? modelName(picked.agent, picked.model)
    : entry.name || 'Choose a model'

  /** What stands in the form: an answer is of what was sent, and leaves once that is changed. */
  const filled = JSON.stringify([name, prompt, cwd, when, model, mode, steps])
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
      name: name.trim() || nameOf(prompt),
      prompt: prompt.trim(),
      cwd,
      setup,
      when,
      ...(steps.length > 0
        ? {
            steps: steps.map(({ key: _key, ...step }) => ({
              ...step,
              name: step.name.trim() || nameOf(step.prompt),
              prompt: step.prompt.trim(),
            })),
          }
        : {}),
      ...(mode === 'full' ? { confirmFull: true } : {}),
    })
    sentWith.current = stamp
    setSent(filled)
    setPhase('sent')
  }

  return (
    <Form
      name={editing ? `Change ${editing.name}` : 'New schedule'}
      verb={editing ? 'Save' : 'Add'}
      ok={ok}
      busy={saving || phase === 'sent'}
      // Only what came of this form's own save: the engine keeps the reason of the last one, also of a
      // form that has been closed.
      error={
        long
          ? 'A prompt can have at most 20,000 letters.'
          : phase === 'refused' && sent === filled
            ? failed
            : undefined
      }
      note={
        repeat === 'webhook'
          ? 'Once added, it has an address a program can call.'
          : 'If Syntax is closed then, it starts when you open it, up to 12 hours later.'
      }
      choices={
        <>
          <Pick label="Repeat" value={repeat} options={REPEATS} onChange={setRepeat} />
          {repeat === 'some' && (
            <span className="f-form__days" role="group" aria-label="Days">
              {WEEK.map((day) => {
                const on = days.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    className="f-sched-day"
                    aria-label={dayName(day)}
                    aria-pressed={on}
                    onClick={() =>
                      setDays(on ? days.filter((one) => one !== day) : [...days, day].sort())
                    }
                  >
                    {dayName(day)[0]}
                  </button>
                )
              })}
            </span>
          )}
          {repeat === 'once' && (
            <Choice word="on">
              <When label="Day" type="date" value={date} onChange={setDate} />
            </Choice>
          )}
          {repeat !== 'webhook' && (
            <Choice word="at">
              <When label="Time" type="time" value={time} onChange={setTime} />
            </Choice>
          )}
          <Choice word="in">
            <Pick
              label="Project"
              value={cwd}
              none="Open a project first"
              disabled={projects.length === 0}
              options={[
                // Without its own row the list would show another project than the one saved.
                ...(cwd !== '' && !projects.some((one) => one.id === cwd)
                  ? [{ id: cwd, label: `${folderName(cwd)} (removed)` }]
                  : []),
                ...projects.map((one) => ({ id: one.id, label: one.name })),
              ]}
              onChange={setCwd}
            />
          </Choice>
          <Choice word="with">
            <ModelChoice value={model} name={chosenModel} onSelect={setModel} />
          </Choice>
          <Pick
            label="Mode"
            value={mode}
            options={ACCESS}
            width={300}
            onChange={(next) => {
              // Full access is confirmed each time it's chosen, never carried over.
              if (next !== mode) setConfirmFull(false)
              setMode(next)
            }}
          />
        </>
      }
      before={
        mode === 'full' && (
          <Toggle
            label="Let it work without asking"
            detail="Also while you are away"
            on={confirmFull}
            onChange={setConfirmFull}
          />
        )
      }
      onSubmit={submit}
      onCancel={onDone}
    >
      {/* Until it is given one it goes by its first words. */}
      <Title value={name} placeholder="Name (optional)" max={LONGEST_NAME} onChange={setName} />
      {/* With steps after it, it is the first of them. */}
      <div className={steps.length > 0 ? 'f-form__step' : undefined}>
        {steps.length > 0 && (
          <span className="f-form__number" aria-hidden>
            1
          </span>
        )}
        <Text
          label="Prompt"
          value={prompt}
          placeholder="What should it do?"
          focus
          small={steps.length > 0}
          onChange={setPrompt}
        />
      </div>
      <FoldEach items={steps} keyOf={(step) => String(step.key)}>
        {(step) => (
          <StepFields
            step={step}
            number={steps.findIndex((one) => one.key === step.key) + 2}
            onChange={(next) =>
              setSteps((all) =>
                all.map((one) => (one.key === step.key ? { ...next, key: one.key } : one)),
              )
            }
            onRemove={() => setSteps((all) => all.filter((one) => one.key !== step.key))}
          />
        )}
      </FoldEach>
      {steps.length < MOST_STEPS && (
        <div className="f-form__more">
          <button
            type="button"
            className="f-form__add"
            onClick={() =>
              setSteps((all) => [
                ...all,
                { key: Math.max(-1, ...all.map((one) => one.key)) + 1, name: '', prompt: '' },
              ])
            }
          >
            <PlusIcon />
            Add a step
          </button>
        </div>
      )}
    </Form>
  )
}

type FormStep = ScheduleStep & { key: number }

/** One further step of a run: what it sends once the one before is done, whose chat it runs in, and
    whether the run waits for you before it. */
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
  const row = useRef<HTMLDivElement>(null)
  const { key: _key, ...plain } = step
  return (
    <div ref={row} className="f-form__step" role="group" aria-label={`Step ${number}`}>
      <span className="f-form__number" aria-hidden>
        {number}
      </span>
      <Text
        label={`Step ${number}`}
        value={step.prompt}
        placeholder="Then what?"
        small
        focus={step.prompt === ''}
        onChange={(prompt) => {
          // A name that came from the words goes with them; one that was given stays.
          const own = step.name !== '' && step.name !== nameOf(step.prompt)
          onChange({ ...plain, prompt, name: own ? step.name : '' })
        }}
      />
      <button
        type="button"
        className="f-form__drop"
        aria-label={`Remove step ${number}`}
        onClick={onRemove}
      >
        <TrashIcon size={14} />
        <Tip label="Remove" end />
      </button>
      <div className="f-form__choices">
        <Pick
          label="Chat"
          value={step.agent ? 'new' : 'same'}
          width={260}
          options={[
            { id: 'same', label: 'In the same chat' },
            {
              id: 'new',
              label: step.agent
                ? `In a new chat with ${modelName(step.agent, step.model ?? '')}`
                : 'In a new chat…',
            },
          ]}
          onChange={(where) => {
            if (where === 'new') return setPicking(true)
            const { agent: _agent, model: _model, ...same } = plain
            onChange(same)
          }}
        />
        <Pick
          label="Before it"
          value={step.ask ? 'ask' : 'go'}
          options={[
            { id: 'go', label: 'Goes on by itself' },
            { id: 'ask', label: 'Asks me first' },
          ]}
          onChange={(how) => {
            const { ask: _ask, ...rest } = plain
            onChange(how === 'ask' ? { ...rest, ask: true } : rest)
          }}
        />
      </div>
      <ModelPicker
        open={picking}
        fromKeys={false}
        anchor={row}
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
