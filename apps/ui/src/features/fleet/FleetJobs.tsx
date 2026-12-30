/**
 * Work sent to and asked for by other devices, one group for each run: its steps with where they
 * run, what they were given (the version, the edits sent along, the prompt), what came back
 * (output, error, exit code, time, a patch) and what can be done about it. Three places:
 *
 *   - Settings: every run, newest first.
 *   - A chat (`threadId`): over its box, one quiet row for each run it started that is still on,
 *     and for the last one that ended until it is put away.
 *   - Waiting (`approvalsOnly`): only the steps that need a yes or a no here.
 *
 * The rows are the chat's steps (`.yl-tl`, chat.css) and nothing is read from here: the store
 * keeps the list current. Everything another device sends is drawn as text.
 */
import { devicesOf } from './WorkflowPlan'
import { threadOfChat } from './WorkflowThread'
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { FleetAction, FleetAnswer, FleetJob, FleetState } from '@harness/contracts'
import { DiffLine } from '../../chat/DiffLine'
import { took } from '../../chat/store'
import {
  FailedIcon,
  RunningIcon,
  SkippedIcon,
  TaskDoneIcon,
  TaskOpenIcon,
  WaitingIcon,
  WarningIcon,
} from '../../icons'
import { ChevronIcon, CloseIcon } from '../../pages/NavIcons'
import { ago } from '../../when'
import { Clock } from '../subagents/parts'
import { fleetAsks } from '../waiting/items'
import { fleetAction, useFleet } from './store'
import '../../styles/chat.css'
import '../../styles/panel.css'
import '../../styles/features/fleet-jobs.css'

type State = FleetJob['state']

/** The words are the owner's to change. */
const STATE_WORDS: Record<State, string> = {
  queued: 'Queued',
  approval: 'Needs you',
  sending: 'Sending',
  waiting: 'Waiting for approval there',
  running: 'Running',
  offline: 'Offline',
  stopping: 'Stopping',
  passed: 'Passed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  unknown: 'Result unknown',
}

/** How a run stands is how its most pressing step does. */
const PRESSING: readonly State[] = [
  'approval',
  'running',
  'stopping',
  'sending',
  'waiting',
  'offline',
  'queued',
  'failed',
  'unknown',
  'cancelled',
  'passed',
]
const ENDED: ReadonlySet<State> = new Set(['passed', 'failed', 'cancelled', 'unknown'])
const MOVES: ReadonlySet<State> = new Set(['running', 'sending', 'stopping'])
const AMBER: ReadonlySet<State> = new Set(['approval', 'failed', 'offline', 'unknown'])

const ended = (job: FleetJob) => ENDED.has(job.state)

export type FleetRun = {
  key: string
  id: string
  direction: FleetJob['direction']
  title: string
  state: State
  /** In the order they run. */
  jobs: FleetJob[]
  at: number
}

/** The runs in a list of steps, newest first. */
export function runsOf(jobs: readonly FleetJob[]): FleetRun[] {
  const groups = new Map<string, FleetJob[]>()
  for (const job of jobs) {
    const key = `${job.direction}:${job.runId}`
    const group = groups.get(key)
    if (group) group.push(job)
    else groups.set(key, [job])
  }
  return [...groups]
    .map(([key, own]) => {
      own.sort((a, b) => a.step - b.step || a.createdAt - b.createdAt)
      const names = [...new Set(own.map((job) => job.name))]
      return {
        key,
        id: own[0]!.runId,
        direction: own[0]!.direction,
        title: names.length === 1 ? names[0]! : `${names[0]} and ${names.length - 1} more`,
        state: PRESSING.find((state) => own.some((job) => job.state === state))!,
        jobs: own,
        // A retried run takes the steps that passed along, as old as they are.
        at: Math.max(...own.map((job) => job.createdAt)),
      }
    })
    .toSorted((a, b) => b.at - a.at)
}

/** The steps a run started itself, without those a retry took along. */
const ownSteps = ({ jobs, at }: FleetRun) => jobs.filter((job) => job.createdAt > at - 5000)

/** The same step's run before this one, once it ended. */
export function lastTimeOf(job: FleetJob, jobs: readonly FleetJob[]): FleetJob | undefined {
  let last: FleetJob | undefined
  for (const one of jobs)
    if (
      ended(one) &&
      one.id !== job.id &&
      one.runId !== job.runId &&
      one.direction === job.direction &&
      one.peerId === job.peerId &&
      one.targetId === job.targetId &&
      one.projectPath === job.projectPath &&
      one.createdAt < job.createdAt &&
      (!last || one.createdAt > last.createdAt)
    )
      last = one
  return last
}

const ESC = String.fromCharCode(27)
const BELL = String.fromCharCode(7)
const COLOURS = new RegExp(
  `${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${BELL}${ESC}]*(?:${BELL}|${ESC}\\\\)?|[@-Z\\\\^_])`,
  'g',
)

/** A program's output as plain lines: no colour codes, and of a line it drew over, the last. */
export const plainOutput = (output: string) =>
  output
    .replace(COLOURS, '')
    .replace(/\r+\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\r+$/, ''))
    .map((line) => line.slice(line.lastIndexOf('\r') + 1))
    .join('\n')

const lastLine = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .findLast(Boolean)

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

function sizeOf(bytes: number) {
  if (bytes < 1024) return plural(bytes, 'byte')
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const versionOf = (job: FleetJob) => job.base.slice(0, 8)
const editsOf = (job: FleetJob) =>
  job.files.length === 0
    ? 'no edits'
    : `${plural(job.files.length, 'selected edit')} (${sizeOf(job.bytes)})`

/** What a step is, and what it does: its `detail` says "<as it was shared> · <what runs>", while
    its `name` is the whole run's. */
function workOf(job: FleetJob): { name: string; does: string } {
  const at = job.detail.indexOf(' · ')
  if (at <= 0) return { name: job.name, does: job.detail }
  return { name: job.detail.slice(0, at), does: job.detail.slice(at + 3) }
}

/** The device among one's own that is this computer (the server's name for it). */
const LOCAL = 'local'
/** Whether a step runs on this computer: asked for by another one, or one's own sent here. */
const runsHere = (job: FleetJob) => job.direction === 'incoming' || job.peerId === LOCAL

function useAct() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const going = useRef(false)
  /** One at a time: a second press while the first is on its way does nothing. */
  const run = async (
    name: string,
    action: FleetAction,
    then?: (answer: FleetAnswer) => void,
  ): Promise<void> => {
    if (going.current) return
    going.current = true
    setBusy(name)
    setError(null)
    try {
      const answer = await fleetAction(action)
      then?.(answer)
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : 'That didn’t work. Try again.')
    } finally {
      going.current = false
      setBusy(null)
    }
  }
  return { busy, error, run }
}

const Problem = ({ words }: { words: string | null }) =>
  words ? (
    <p className="f-fleet__problem" role="alert">
      {words}
    </p>
  ) : null

function Mark({ state }: { state: State }) {
  if (MOVES.has(state)) return <RunningIcon />
  if (state === 'approval' || state === 'waiting') return <WaitingIcon />
  if (state === 'queued') return <TaskOpenIcon size={14} />
  if (state === 'passed') return <TaskDoneIcon size={14} />
  if (state === 'failed') return <FailedIcon size={14} />
  if (state === 'cancelled') return <SkippedIcon size={14} />
  return <WarningIcon size={14} />
}

function Took({ jobs }: { jobs: readonly FleetJob[] }) {
  const starts = jobs.flatMap((job) => (job.startedAt === undefined ? [] : [job.startedAt]))
  if (starts.length === 0) return null
  const from = Math.min(...starts)
  if (jobs.some((job) => MOVES.has(job.state))) return <Clock since={from} />
  if (!jobs.every(ended)) return null
  return <>{took(Math.max(0, Math.max(...jobs.map((job) => job.updatedAt)) - from))}</>
}

/** Text that grows at its end: it stays at the end while you are there. */
function Output({ text, label }: { text: string; label: string }) {
  const box = useRef<HTMLPreElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])
  return (
    <pre
      className="yl-tl__out f-fleet__out"
      ref={box}
      tabIndex={0}
      aria-label={label}
      onScroll={(e) => {
        const { scrollHeight, scrollTop, clientHeight } = e.currentTarget
        atEnd.current = scrollHeight - scrollTop - clientHeight < 24
      }}
    >
      {text}
    </pre>
  )
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="f-fleet__fact">
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
)

/** What a step was given: the version, the edits that went with it, by name once asked for. */
function Input({ job }: { job: FleetJob }) {
  const [open, setOpen] = useState(false)
  return (
    <Fact name="Version">
      <span title={`Commit ${job.base}, snapshot ${job.snapshotId}`}>
        <code>{versionOf(job)}</code> with {editsOf(job)}
      </span>
      {job.files.length > 0 && (
        <button className="f-fleet__link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide files' : 'Show files'}
        </button>
      )}
      {open && (
        <ul className="f-fleet__files">
          {job.files.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </ul>
      )}
    </Fact>
  )
}

/** The whole command of a check that runs here, from what was shared here: its arguments never go
    to another device, and `detail` names the program alone. */
function commandOf(job: FleetJob, state: FleetState): string | undefined {
  if (!runsHere(job)) return undefined
  const recipe = state.shares.find((share) => share.id === job.targetId)?.recipe
  if (recipe?.kind !== 'check') return undefined
  return [recipe.executable, ...recipe.args]
    .map((part) => (/^[^\s"']+$/.test(part) ? part : JSON.stringify(part)))
    .join(' ')
}

function Work({ job, state }: { job: FleetJob; state: FleetState }) {
  const command = commandOf(job, state)
  const does = command ?? workOf(job).does
  return (
    <>
      {does && (
        <Fact name={job.kind === 'agent' ? 'Agent' : command ? 'Command' : 'Program'}>
          <span data-mono={job.kind === 'check' || undefined}>{does}</span>
        </Fact>
      )}
      {job.prompt && (
        <Fact name="Prompt">
          <p className="f-fleet__prompt">{job.prompt}</p>
        </Fact>
      )}
    </>
  )
}

/** The bytes of a patch as it is sent (base64). */
export const patchBytes = (patch: string) => Uint8Array.from(atob(patch), (c) => c.charCodeAt(0))

type PatchLine = { kind?: 'add' | 'del' | 'hunk' | 'note'; text: string }
const PATCH_LINES = 400

/** A git patch as the lines to show: a heading for each file, its hunks, nothing of a binary. */
export function patchLines(patch: string): PatchLine[] {
  const lines: PatchLine[] = []
  let within: 'head' | 'hunk' | 'binary' = 'head'
  for (const line of patch.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      within = 'head'
      lines.push({ kind: 'hunk', text: line.slice('diff --git '.length) })
    } else if (within === 'binary') continue
    else if (line === 'GIT binary patch') {
      within = 'binary'
      lines.push({ kind: 'note', text: 'Binary file, in the saved patch' })
    } else if (line.startsWith('@@')) {
      within = 'hunk'
      lines.push({ kind: 'note', text: line })
    } else if (within === 'hunk') {
      if (line.startsWith('+')) lines.push({ kind: 'add', text: line.slice(1) })
      else if (line.startsWith('-')) lines.push({ kind: 'del', text: line.slice(1) })
      else if (line.startsWith('\\')) lines.push({ kind: 'note', text: line.slice(2) })
      else lines.push({ text: line.slice(1) })
    } else if (/^(?:new|deleted) file|^(?:rename|copy) (?:from|to) /.test(line))
      lines.push({ kind: 'note', text: line })
  }
  return lines
}

function save(bytes: Uint8Array<ArrayBuffer>, file: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'text/x-patch' }))
  const link = document.createElement('a')
  link.href = url
  link.download = file
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** The patch a step came back with: read from the server only when it is asked for. */
function Patch({ job, name }: { job: FleetJob; name: string }) {
  const { busy, error, run } = useAct()
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer> | null>(null)
  const [open, setOpen] = useState(false)
  const load = (what: string, then: (bytes: Uint8Array<ArrayBuffer>) => void) => {
    if (bytes) return then(bytes)
    void run(what, { op: 'patch', id: job.id }, (answer) => {
      if (!answer.patch) throw new Error('The patch is no longer there.')
      let read
      try {
        read = patchBytes(answer.patch)
      } catch {
        throw new Error('The patch arrived damaged. Try again.')
      }
      setBytes(read)
      then(read)
    })
  }
  const lines = open && bytes ? patchLines(new TextDecoder().decode(bytes)) : []
  const file = `${name.replace(/[^\w.-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'step'}-${versionOf(job)}.patch`
  return (
    <div className="f-fleet__patch">
      <div className="f-fleet__acts">
        <span className="f-fleet__quiet">
          Patch made on <code>{versionOf(job)}</code>
        </span>
        <button
          className="yl-set__btn"
          disabled={busy !== null}
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : load('show', () => setOpen(true)))}
        >
          {open ? 'Hide patch' : busy === 'show' ? 'Loading' : 'Show patch'}
        </button>
        <button
          className="yl-set__btn"
          disabled={busy !== null}
          onClick={() => load('save', (read) => save(read, file))}
        >
          {busy === 'save' ? 'Loading' : 'Save patch'}
        </button>
      </div>
      <Problem words={error} />
      {open && bytes && (
        <div className="yl-diff f-fleet__diff" tabIndex={0} aria-label="Patch">
          {lines.slice(0, PATCH_LINES).map((line, at) => (
            <DiffLine
              key={at}
              kind={line.kind}
              number={null}
              text={line.text}
              ink={undefined}
              marks={undefined}
            />
          ))}
          {lines.length > PATCH_LINES && (
            <p className="f-fleet__quiet">
              {plural(lines.length - PATCH_LINES, 'more line')} in the saved patch
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** A press this soon after a card came up was meant for what stood there before. */
const FRESH_MS = 400

/** What allowing a step means, said before it is allowed. */
function askOf(job: FleetJob, device: string) {
  const { peerName: peer } = job
  const agent = job.kind === 'agent'
  if (!runsHere(job))
    return {
      title: `Send this to ${peer}?`,
      means: `${peer} gets version ${versionOf(job)} with ${editsOf(job)}, and ${
        agent ? 'an agent works on it there' : 'runs its check on it there'
      }.`,
    }
  const here = device ? `this computer (${device})` : 'this computer'
  const runs = `${agent ? 'The agent and the scripts' : 'The scripts'} of this repository run on ${here}, as you.`
  if (job.direction === 'outgoing')
    return { title: agent ? 'Run this agent here?' : 'Run this here?', means: runs }
  return {
    title: agent ? `Let ${peer} run an agent here?` : `Let ${peer} run this here?`,
    means: `${runs} ${peer} gets ${
      agent ? 'the output, the result and the patch the agent makes' : 'the output and the result'
    }.`,
  }
}

/** A step that needs a yes or a no here: the chat's own ask (`.yl-tl[data-card]`). */
function Approval({ job, state }: { job: FleetJob; state: FleetState }) {
  const { busy, error, run } = useAct()
  const since = useRef(0)
  useLayoutEffect(() => {
    since.current = performance.now()
  }, [])
  const { title, means } = askOf(job, state.name)
  const decide = (allow: boolean, clicks: number) => {
    if (clicks > 1 || (clicks > 0 && performance.now() - since.current < FRESH_MS)) return
    void run(allow ? 'allow' : 'deny', { op: 'decide', id: job.id, allow })
  }
  return (
    <div className="yl-tl f-fleet__ask" data-card="" data-job={job.id} data-state="asking">
      <div className="yl-tl__paper">
        <div className="f-fleet__asked">
          <p className="f-fleet__name">
            <WaitingIcon />
            <span>{workOf(job).name}</span>
          </p>
          <p className="f-fleet__means">{means}</p>
          <dl className="f-fleet__facts">
            <Work job={job} state={state} />
            <Fact name="Project">
              <span data-mono>{job.projectPath}</span>
            </Fact>
            <Input job={job} />
          </dl>
          <Problem words={error} />
        </div>
      </div>
      <div className="yl-tl__ask">
        <span className="yl-tl__q">{title}</span>
        <button
          className="yl-set__btn"
          disabled={busy !== null}
          onClick={(e) => decide(false, e.detail)}
        >
          Deny
        </button>
        <button
          className="yl-set__btn"
          data-ink=""
          disabled={busy !== null}
          onClick={(e) => decide(true, e.detail)}
        >
          Allow
        </button>
      </div>
    </div>
  )
}

/** One line on what stands in the way, or the newest thing the step printed. */
function saysOf(job: FleetJob, output: string) {
  const was = job.startedAt === undefined ? 'It had not started.' : 'It was running.'
  if (job.error) return job.error
  if (job.state === 'offline') return `${job.peerName} can’t be reached. ${was}`
  if (job.state === 'unknown') return `${job.peerName} never said how it ended. ${was}`
  if (job.state === 'failed' || job.state === 'running') return lastLine(output)
  return undefined
}

/** What a step was given and what came back. */
function StepBody({ job, state }: { job: FleetJob; state: FleetState }) {
  const { name } = workOf(job)
  const output = plainOutput(job.output)
  const last = lastTimeOf(job, state.jobs)
  const result = [
    job.exitCode === undefined ? '' : `Exit code ${job.exitCode}`,
    ended(job) && job.startedAt !== undefined
      ? took(Math.max(0, job.updatedAt - job.startedAt))
      : '',
  ].filter(Boolean)
  return (
    <div className="f-fleet__more" data-job={job.id}>
      {(job.error || job.state === 'offline' || job.state === 'unknown') && (
        <p className="f-fleet__problem">{saysOf(job, output)}</p>
      )}
      <dl className="f-fleet__facts">
        <Fact name={job.direction === 'incoming' ? 'Asked by' : 'Runs on'}>{job.peerName}</Fact>
        <Work job={job} state={state} />
        <Input job={job} />
        {result.length > 0 && <Fact name="Result">{result.join(' · ')}</Fact>}
        {last && (
          <Fact name="Last time">
            {[
              STATE_WORDS[last.state],
              last.startedAt === undefined
                ? ''
                : took(Math.max(0, last.updatedAt - last.startedAt)),
              ago(last.updatedAt, Date.now()),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Fact>
        )}
      </dl>
      {output.trim() && <Output text={output} label={`Output of ${name}`} />}
      {job.hasPatch && <Patch job={job} name={name} />}
    </div>
  )
}

const Says = ({ job }: { job: FleetJob }) => {
  const says = saysOf(job, plainOutput(job.output))
  return says ? <p className="yl-tl__says">{says}</p> : null
}

function Step({ job, state }: { job: FleetJob; state: FleetState }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="yl-tl" data-state={job.state} data-step={job.id}>
      <button className="yl-tl__row yl-hov" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="yl-tl__icon">
          <Mark state={job.state} />
        </span>
        <span className="yl-tl__words">
          <span className="yl-tl__title">{workOf(job).name}</span>
          <span className="yl-tl__detail">{job.peerName}</span>
        </span>
        <span className="yl-tl__note" data-high={AMBER.has(job.state) || undefined}>
          {STATE_WORDS[job.state]}
        </span>
        <span className="yl-tl__time">
          <Took jobs={[job]} />
        </span>
        <ChevronIcon className="yl-tl__chev" size={14} />
      </button>
      {open ? <StepBody job={job} state={state} /> : <Says job={job} />}
    </div>
  )
}

/** How far a run is, in a few words. */
function standOf({ jobs, state }: FleetRun) {
  if (jobs.length === 1 || state === 'approval' || state === 'offline') return STATE_WORDS[state]
  const passed = jobs.filter((job) => job.state === 'passed').length
  if (passed === jobs.length) return `All ${passed} passed`
  return `${passed} of ${jobs.length} passed`
}

function whereOf({ jobs, direction }: FleetRun) {
  const peers = [...new Set(jobs.map((job) => job.peerName))]
  const word = direction === 'incoming' ? 'from' : 'on'
  if (jobs.every((job) => job.direction === 'outgoing' && job.peerId === LOCAL))
    return 'on this computer'
  return `${word} ${peers.length === 1 ? peers[0] : `${peers.length} devices`}`
}

function Run({
  run,
  state,
  onHide,
}: {
  run: FleetRun
  state: FleetState
  /** In a chat: puts a run that ended away. */
  onHide?: () => void
}) {
  const { busy, error, run: act } = useAct()
  const [opened, setOpened] = useState<boolean | null>(null)
  const [checked, setChecked] = useState(false)
  const [saved, setSaved] = useState(false)
  const { jobs } = run
  const over = jobs.every(ended)
  const mine = run.direction === 'outgoing'
  const stale = jobs.some((job) => job.stale)
  const passed = jobs.every((job) => job.state === 'passed')
  // Work whose end nobody knows may still be on over there: it is looked at first.
  const again = mine && over && jobs.every((job) => job.state !== 'unknown')
  const only = jobs.length === 1 ? jobs[0]! : undefined
  const stopping = jobs.every((job) => ended(job) || job.state === 'stopping')
  // An ask is never folded away from the start; everything else opens when it is opened.
  const open = opened ?? run.state === 'approval'
  const retry = () =>
    void act('retry', { op: 'retry', runId: run.id, requestId: crypto.randomUUID() })
  return (
    <section
      className="f-fleet__run"
      data-run={run.id}
      data-state={run.state}
      aria-label={run.title}
    >
      <div className="f-fleet__head">
        <button className="yl-tl__row yl-hov" aria-expanded={open} onClick={() => setOpened(!open)}>
          <span className="yl-tl__icon" data-now={MOVES.has(run.state) || undefined}>
            <Mark state={run.state} />
          </span>
          <span className="yl-tl__words">
            <span className="yl-tl__title">{run.title}</span>
            <span className="yl-tl__detail">{whereOf(run)}</span>
          </span>
          {stale && (
            <span className="yl-tl__note" data-high="">
              Files changed since
            </span>
          )}
          <span className="yl-tl__note" data-high={AMBER.has(run.state) || undefined} role="status">
            {standOf(run)}
          </span>
          <span className="yl-tl__time">
            <Took jobs={ownSteps(run)} />
          </span>
          <ChevronIcon className="yl-tl__chev" size={14} />
        </button>
        {!over && only?.state !== 'approval' && (
          <button
            className="yl-set__btn"
            disabled={busy !== null || stopping}
            aria-label={`Stop ${run.title}`}
            onClick={() => void act('stop', { op: 'stop', runId: run.id })}
          >
            {stopping || busy === 'stop' ? 'Stopping' : 'Stop'}
          </button>
        )}
        {again && !passed && (
          <button
            className="yl-set__btn"
            disabled={busy !== null}
            aria-label={`Retry ${run.title}`}
            onClick={retry}
          >
            {busy === 'retry' ? 'Starting' : 'Retry'}
          </button>
        )}
        {onHide && over && (
          <button
            className="yl-over__close yl-hov"
            aria-label={`Hide ${run.title}`}
            onClick={onHide}
          >
            <CloseIcon size={12} />
          </button>
        )}
      </div>
      <Problem words={error} />
      {only && !open && <Says job={only} />}
      {open && (
        <div className="f-fleet__steps" data-only={only ? '' : undefined}>
          {jobs.map((job) =>
            job.state === 'approval' ? (
              <Approval key={job.id} job={job} state={state} />
            ) : only ? (
              <StepBody key={job.id} job={job} state={state} />
            ) : (
              <Step key={job.id} job={job} state={state} />
            ),
          )}
          {mine && over && (
            <div className="f-fleet__acts">
              <span className="f-fleet__quiet" role="status">
                {stale
                  ? 'The files changed since this ran.'
                  : checked
                    ? 'The files are as they were when this ran.'
                    : ''}
              </span>
              <button
                className="yl-set__btn"
                disabled={busy !== null}
                onClick={() =>
                  void act('verify', { op: 'verify', runId: run.id }, () => setChecked(true))
                }
              >
                {busy === 'verify' ? 'Checking' : 'Check for changes'}
              </button>
              {passed && !only?.hostProjectId && (
                <button
                  className="yl-set__btn"
                  disabled={saved || busy !== null}
                  onClick={() =>
                    void act('saveRun', { op: 'saveRun', runId: run.id }, () => setSaved(true))
                  }
                >
                  {saved ? 'Saved in Devices' : 'Save as workflow'}
                </button>
              )}
              {again && passed && (
                <button className="yl-set__btn" disabled={busy !== null} onClick={retry}>
                  {busy === 'retry' ? 'Starting' : 'Run again'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

const HIDDEN = 'yolren.fleet.hidden'
const readHidden = (): string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(HIDDEN) ?? '[]')
    return Array.isArray(kept) ? kept.filter((one) => typeof one === 'string') : []
  } catch {
    return []
  }
}

/** Over a chat's box: the runs it started that are still on, and the last one that ended. */
function ChatRuns({ threadId, state }: { threadId: string; state: FleetState }) {
  const [hidden, setHidden] = useState(readHidden)
  const runs = runsOf(
    state.jobs.filter((job) => job.direction === 'outgoing' && job.threadId === threadId),
  )
  const newest = runs[0]?.key
  const shown = runs.filter(
    (run) => !run.jobs.every(ended) || (run.key === newest && !hidden.includes(run.key)),
  )
  if (shown.length === 0) return null
  const hide = (key: string) => {
    const next = [...readHidden().filter((one) => one !== key), key].slice(-50)
    setHidden(next)
    try {
      localStorage.setItem(HIDDEN, JSON.stringify(next))
    } catch {
      // Hidden in this window then.
    }
  }
  return (
    <div className="yl-acc f-fleet-chat" data-open="">
      <div className="f-fleet">
        {shown.map((run) => (
          <Run key={run.key} run={run} state={state} onHide={() => hide(run.key)} />
        ))}
      </div>
    </div>
  )
}

/** How many runs Settings lists before the rest are asked for. */
const FIRST_RUNS = 10

function AllRuns({ state }: { state: FleetState }) {
  const [all, setAll] = useState(false)
  const runs = runsOf(state.jobs)
  // It is the last line of Workflows, which is not there without a device to send work to
  // (FleetWorkflows.tsx).
  if (runs.length === 0)
    return devicesOf(state).length > 0 || state.workflows.length > 0 ? (
      <p className="f-fleet__quiet">Nothing has run yet.</p>
    ) : null
  return (
    <div className="f-fleet">
      {(all ? runs : runs.slice(0, FIRST_RUNS)).map((run) => (
        <Run key={run.key} run={run} state={state} />
      ))}
      {!all && runs.length > FIRST_RUNS && (
        <button className="yl-more yl-hov" onClick={() => setAll(true)}>
          Show all {runs.length} runs
        </button>
      )}
    </div>
  )
}

// Resolve the alias only on a device update, never on a streamed token.
export const ChatFleetJobs = memo(function ChatFleetJobs({ chat }: { chat: string }) {
  const state = useFleet()
  return state?.jobs.length ? <ChatRuns threadId={threadOfChat(chat)} state={state} /> : null
})

export function FleetJobs({
  threadId,
  approvalsOnly,
}: {
  threadId?: string
  approvalsOnly?: boolean
}) {
  const state = useFleet()
  if (!state) return null
  if (approvalsOnly) {
    const asks = fleetAsks(state)
    if (asks.length === 0) return null
    return (
      <div className="f-fleet">
        {asks.map((job) => (
          <Approval key={job.id} job={job} state={state} />
        ))}
      </div>
    )
  }
  if (threadId !== undefined) return <ChatRuns threadId={threadId} state={state} />
  return <AllRuns state={state} />
}
