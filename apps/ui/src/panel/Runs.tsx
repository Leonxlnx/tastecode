/**
 * The right panel's Runs: the groups of parallel runs started in this folder (`/parallel` in
 * the chat box): those with a run at work on top, then the newest first. Each run is a row in
 * the Background tasks' pattern: where it stands, what it changed (open the row for the files),
 * Open brings its chat up in a tab, and Keep takes its changes into the chat the prompt came
 * from and removes every run's checkout, which closes the runs' chats: Open is there only for a
 * chat that still is in the chat list.
 * Stop all stops the runs that still work.
 */
import { Flipping } from '../Flipping'
import { Fold } from '../Fold'
import { useEffect, useState } from 'react'
import type { ParallelFolder, ParallelGroup, ParallelRun } from '@yolren/contracts'
import { useAgents } from '../agents'
import { useCurrentChat, useSummary } from '../chat/store'
import { runningLook } from '../chats'
import { takeAsk, usePanelAsk } from '../features/links/open'
import { beginRuns } from '../features/parallel/begin'
import { useParallelEnabled } from '../features/parallel/parallel'
import { groupBusy, keepRun, runBusy, stopGroup, useRunGroups } from '../features/parallel/store'
import { whenAsked } from '../features/subagents/asked'
import { FailedIcon, RunningIcon, StopIcon, WaitingIcon } from '../icons'
import { CheckIcon, ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { askTab } from '../tabAsk'
import { projectOf, useWorkspace } from '../workspace'
import { Empty, PaneHead } from './parts'

/** The project folder groups are kept under: the chat's own folder, else the chat box's. */
function useRunsFolder(): string | null {
  const workspace = useWorkspace()
  const summary = useSummary(useCurrentChat())
  if (summary) return summary.cwd ?? null
  const project = projectOf(workspace)
  return project.opened ? project.id : null
}

/** A model's own name (Opus 5.5) for its id, from the agents this app knows; else the id. */
function useModelName(model: string | undefined): string | undefined {
  const { agents } = useAgents()
  if (!model) return undefined
  for (const agent of agents)
    for (const one of agent.models ?? []) if (one.id === model) return one.name
  return model
}

const STATE_WORDS: Record<ParallelRun['state'], string> = {
  starting: 'Starting',
  working: 'Working',
  needs_you: 'Needs you',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  unconfirmed: 'Not confirmed',
}

/** A folder the way a person names it: its last part, and the branch it is on. */
export function folderWords(target: ParallelFolder): string {
  const name = target.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? target.folder
  return target.branch ? `${name} on ${target.branch}` : name
}

/** Whether the folder the changes would go to is no longer the one the runs started from. */
export function targetMoved(group: ParallelGroup): boolean {
  const { target, startTarget } = group
  return (
    !!target &&
    !!startTarget &&
    (target.folder !== startTarget.folder || target.branch !== startTarget.branch)
  )
}

/** What the person is asked before a run is kept: where its changes go and what happens to the others. */
export function keepQuestion(group: ParallelGroup): string {
  const others =
    'The other runs stop, and their work stays on its own branches. Files Git ignores aren’t kept.'
  const target = group.target
  if (!target) return others
  if (targetMoved(group) && group.startTarget)
    return `Its changes go to ${folderWords(target)}, not ${folderWords(group.startTarget)} as when the runs started. ${others}`
  return `Its changes go to ${folderWords(target)}. ${others}`
}

/** What a run changed, in a few words: files and commits. */
export function changeWords(run: ParallelRun): string | undefined {
  const result = run.result
  if (!result) return undefined
  if (result.fileCount === 0 && result.commits === 0) return 'No changes'
  const parts = [`${result.fileCount} ${result.fileCount === 1 ? 'file' : 'files'}`]
  if (result.commits) parts.push(`${result.commits} ${result.commits === 1 ? 'commit' : 'commits'}`)
  return parts.join(', ')
}

/** Whether a run can be kept now: nothing was kept or is being kept, the run is not working
    itself (the others are stopped by Keep), has a chat and left something to keep. */
export function canKeep(group: ParallelGroup, run: ParallelRun): boolean {
  return (
    !group.kept &&
    !group.keeping &&
    !runBusy(run.state) &&
    !!run.chat &&
    !!run.result &&
    (run.result.fileCount > 0 || run.result.commits > 0)
  )
}

export function RunsPane({ active }: PaneProps) {
  const cwd = useRunsFolder()
  const enabled = useParallelEnabled()
  const { groups, error, unread } = useRunGroups(enabled ? cwd : null, active)
  const asked = usePanelAsk('runs')
  useEffect(() => {
    if (asked && active) takeAsk(asked.id)
  }, [asked, active])

  // Read again with the list: only the day changes how a time is said.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => setNow(Date.now()), [groups, active])
  const inOrder = [...groups].sort(
    (a, b) => Number(groupBusy(b)) - Number(groupBusy(a)) || b.created - a.created,
  )

  const working = groups.reduce(
    (sum, group) => sum + group.runs.filter((run) => runBusy(run.state)).length,
    0,
  )

  return (
    <>
      <Fold>{working > 0 && <PaneHead title="Parallel runs" detail={`${working} working`} />}</Fold>
      <div className="yl-pane__body">
        {!enabled ? (
          <Empty title="Parallel runs are off" detail="This app’s server has them turned off." />
        ) : unread ? null : groups.length === 0 ? (
          <Empty
            title="No parallel runs here"
            detail={
              error ??
              'Type /parallel 3 before a prompt: three runs at once, each in its own copy of the project. Keep the one you like.'
            }
            {...(error ? {} : { action: { label: 'Put it in the chat box', onClick: beginRuns } })}
          />
        ) : (
          <Flipping of={inOrder.map((group) => group.id).join(' ')}>
            {inOrder.map((group) => (
              <GroupBlock key={group.id} group={group} now={now} />
            ))}
          </Flipping>
        )}
      </div>
    </>
  )
}

function GroupBlock({ group, now }: { group: ParallelGroup; now: number }) {
  const [open, setOpen] = useState<number[]>([])
  // Why the last Stop or Keep failed, and the note the group had when it was asked for.
  const [problem, setProblem] = useState<{ why: string; note: string | undefined } | null>(null)
  const [asking, setAsking] = useState<number | null>(null)
  const [pending, setPending] = useState<'stop' | 'keep' | null>(null)
  const busy = groupBusy(group)
  const kept = group.kept ? group.runs.find((run) => run.chat === group.kept) : undefined

  // From the click on: the server says so only with its next answer.
  const keeping = !kept && (!!group.keeping || pending === 'keep')
  // A Keep whose answer was lost with the connection went on, or was cut off, which a new note
  // says: what came of it counts. The note of an earlier Keep says nothing of this one.
  const answered = keeping || !!kept || (!!group.keepNote && group.keepNote !== problem?.note)
  const failed = (why: string | undefined) => setProblem(why ? { why, note: group.keepNote } : null)

  const stop = () => {
    setPending('stop')
    void stopGroup(group.id).then((error) => {
      setPending(null)
      failed(error)
    })
  }
  const keep = (run: ParallelRun) => {
    setAsking(null)
    setProblem(null)
    setPending('keep')
    // The folder and branch the question named: the server refuses if they changed since.
    void keepRun(group.id, run.chat!, group.target).then((error) => {
      setPending(null)
      failed(error)
    })
  }

  return (
    <section className="yl-runs__group" data-flip={group.id} aria-label={`Runs of ${group.prompt}`}>
      <div className="yl-runs__head">
        <span className="yl-runs__prompt" title={group.prompt}>
          {group.prompt}
        </span>
        <span className="yl-runs__when">{whenAsked(group.created, now)}</span>
        {busy && (
          <button className="yl-textbtn yl-arrive" disabled={!!pending} onClick={stop}>
            Stop all
          </button>
        )}
      </div>
      <Fold>
        {kept && (
          <p className="yl-runs__said" role="status" title={group.keptInto?.folder}>
            {group.keptInto
              ? `Kept run ${kept.number}. Its changes are in ${folderWords(group.keptInto)}.`
              : `Kept run ${kept.number}.`}
          </p>
        )}
      </Fold>
      <Fold>
        {keeping && (
          <p className="yl-runs__said" role="status">
            Keeping…
          </p>
        )}
      </Fold>
      <Fold>
        {group.keepNote && !kept && (
          <p className="yl-runs__said" role="status">
            {group.keepNote}
          </p>
        )}
      </Fold>
      <Fold>
        {problem && !answered && (
          <p className="yl-runs__said" role="alert" data-tone="bad">
            {problem.why}
          </p>
        )}
      </Fold>
      <div className="yl-tasks">
        {group.runs.map((run) => (
          <RunRow
            key={run.number}
            run={run}
            kept={group.kept === run.chat && !!run.chat}
            open={open.includes(run.number)}
            onToggle={() =>
              setOpen((all) =>
                all.includes(run.number)
                  ? all.filter((one) => one !== run.number)
                  : [...all, run.number],
              )
            }
            keepable={canKeep(group, run) && !pending}
            asking={asking === run.number}
            question={{ words: keepQuestion(group), folder: group.target?.folder }}
            onAsk={(on) => setAsking(on ? run.number : null)}
            onKeep={() => keep(run)}
          />
        ))}
      </div>
    </section>
  )
}

function Mark({ run }: { run: ParallelRun }) {
  if (run.state === 'starting' || run.state === 'working')
    return <RunningIcon {...runningLook(`run:${run.chat ?? run.number}`)} />
  if (run.state === 'needs_you' || run.state === 'unconfirmed') return <WaitingIcon />
  if (run.state === 'failed') return <FailedIcon />
  if (run.state === 'stopped') return <StopIcon size={14} />
  return <CheckIcon size={14} />
}

function RunRow({
  run,
  kept,
  open,
  onToggle,
  keepable,
  asking,
  question,
  onAsk,
  onKeep,
}: {
  run: ParallelRun
  kept: boolean
  open: boolean
  onToggle: () => void
  keepable: boolean
  /** Keep was pressed: what comes of it stands under the run until it is said yes or no to. */
  asking: boolean
  question: { words: string; folder: string | undefined }
  onAsk: (on: boolean) => void
  onKeep: () => void
}) {
  const name = `Run ${run.number}`
  const listed = useSummary(run.chat ?? null) !== null
  const what = useModelName(run.model) ?? run.provider
  // A kept run's changes are in the chat's folder now; its removed checkout has none to count.
  // One that failed before it changed anything leaves its line to the reason.
  const nothing = run.error && !run.result?.fileCount && !run.result?.commits
  const changes = kept || nothing ? undefined : changeWords(run)
  const status = kept ? 'done' : run.state === 'done' ? 'done' : run.state
  const files = run.result?.files ?? []
  // Once its checkout is gone, its work lives on its branch: say which, so it can be found.
  const home = run.saved?.branch ?? run.branch
  const where = run.cleanupError
    ? run.cleanupError
    : run.checkoutRemoved && home && !kept
      ? `On ${home}`
      : undefined
  return (
    <div className="yl-task yl-prun" data-status={status}>
      <div className="yl-task__row">
        <button
          className="yl-task__main"
          aria-expanded={open}
          onClick={onToggle}
          disabled={files.length === 0}
        >
          <span className="yl-row__icon yl-task__mark">
            <Mark run={run} />
            {files.length > 0 && <ChevronIcon size={14} className="yl-row__chevron" />}
          </span>
          <span className="yl-task__text">
            <span className="yl-prun__name">
              {name}
              <span className="yl-prun__what"> · {what}</span>
            </span>
            <span className="yl-task__meta">
              <span
                key={status}
                className="yl-task__from yl-arrive"
                title={run.error}
                data-long={!!run.error}
              >
                {kept ? 'Kept' : STATE_WORDS[run.state]}
                {run.error ? ` · ${run.error}` : ''}
              </span>
              {changes && <span className="yl-task__when yl-arrive">{changes}</span>}
              {where && (
                <span
                  className="yl-task__when yl-prun__where yl-arrive"
                  title={where}
                  data-tone={run.cleanupError ? 'bad' : undefined}
                >
                  {where}
                </span>
              )}
            </span>
          </span>
        </button>
        <span className="yl-prun__acts">
          {listed && (
            <button
              className="yl-textbtn yl-arrive"
              aria-label={`Open ${name}`}
              onClick={() => askTab({ page: `chat:${run.chat}` })}
            >
              Open
            </button>
          )}
          {keepable && !asking && (
            <button
              className="yl-textbtn yl-arrive"
              aria-label={`Keep ${name}`}
              onClick={() => onAsk(true)}
            >
              Keep
            </button>
          )}
        </span>
      </div>
      <Fold>
        {keepable && asking && (
          <div
            className="yl-prun__ask"
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              // The question goes, not the chat's turn (ChatView stops a turn on Escape).
              e.preventDefault()
              e.stopPropagation()
              onAsk(false)
            }}
          >
            <p className="yl-prun__question" role="status" title={question.folder}>
              {question.words}
            </p>
            <span className="yl-side__gap" />
            <button className="yl-set__btn" autoFocus onClick={() => onAsk(false)}>
              Cancel
            </button>
            <button
              className="yl-set__btn"
              data-ink=""
              aria-label={`Keep ${name} and stop the others`}
              onClick={onKeep}
            >
              Keep {name.toLowerCase()}
            </button>
          </div>
        )}
      </Fold>
      <div className="yl-acc" data-open={(open && files.length > 0) || undefined}>
        <div className="yl-acc__inner">
          <div className="yl-task__out">
            {files.map((file) => (
              <div key={file} className="yl-task__line">
                {file}
              </div>
            ))}
            {run.result && run.result.fileCount > files.length && (
              <div className="yl-task__line">and {run.result.fileCount - files.length} more</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
