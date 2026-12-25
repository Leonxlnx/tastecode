import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSummary } from '../chat/store'
import { runningLook } from '../chats'
import { play, snapshot, type Snapshot } from '../flip'
import { FailedIcon, RunningIcon, StopIcon } from '../icons'
import { CheckIcon, ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { askTab } from '../tabAsk'
import { Empty, PaneHead } from './parts'
import {
  clearFinished,
  runningCount,
  shownLine,
  stopTask,
  useTasks,
  useTasksHeard,
  type Task,
} from '../tasks'

const S = 1000
const M = 60 * S

function span(ms: number) {
  const s = Math.max(0, Math.floor(ms / S))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

function ago(ms: number) {
  const m = Math.round(ms / M)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  return `${Math.round(m / 60)}h ago`
}

export function TasksPane({ active }: PaneProps) {
  const tasks = useTasks()
  const [openIds, setOpenIds] = useState<string[]>([])
  const [now, setNow] = useState(() => Date.now())
  const list = useRef<HTMLDivElement>(null)
  const flipFrom = useRef<Snapshot | null>(null)

  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), S)
    return () => clearInterval(timer)
  }, [active])

  useLayoutEffect(() => {
    if (flipFrom.current && list.current) play(list.current, flipFrom.current)
    flipFrom.current = null
  })

  const clear = () => {
    if (list.current) flipFrom.current = snapshot(list.current)
    clearFinished()
  }

  const heard = useTasksHeard()
  const running = runningCount(tasks)
  const finished = tasks.length - running

  return (
    <>
      <PaneHead title="Background tasks" detail={running ? `${running} running` : undefined}>
        {finished > 0 && (
          <button className="yl-textbtn" onClick={clear}>
            Clear finished
          </button>
        )}
      </PaneHead>
      <div className="yl-pane__body">
        {tasks.length === 0 && !heard ? null : tasks.length === 0 ? (
          <Empty
            title="Nothing running"
            detail="Servers, watchers and builds that agents start show up here."
          />
        ) : (
          <div className="yl-tasks" ref={list}>
            {tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                now={now}
                open={openIds.includes(task.id)}
                onToggle={() =>
                  setOpenIds((all) =>
                    all.includes(task.id)
                      ? all.filter((one) => one !== task.id)
                      : [...all, task.id],
                  )
                }
                onStop={() => stopTask(task.id)}
              />
            ))}
          </div>
        )}
      </div>
    </>
  )
}

function Mark({ task }: { task: Task }) {
  if (task.status === 'running') return <RunningIcon {...runningLook(`task:${task.id}`)} />
  if (task.status === 'failed') return <FailedIcon />
  if (task.status === 'stopped') return <StopIcon size={14} />
  return <CheckIcon size={14} />
}

function TaskRow({
  task,
  now,
  open,
  onToggle,
  onStop,
}: {
  task: Task
  now: number
  open: boolean
  onToggle: () => void
  onStop: () => void
}) {
  const out = useRef<HTMLDivElement>(null)
  const lines = task.output.slice(-40)
  // The server reports no output: such a row leads to the chat the task belongs to.
  const prints = lines.length > 0
  const listed = useSummary(task.live?.threadId ?? null) !== null
  const chat = listed ? task.live?.threadId : undefined
  // A bounded line; the hint carries all of it.
  const command = shownLine(task.command)

  useLayoutEffect(() => {
    const el = out.current
    if (el && open) el.scrollTop = el.scrollHeight
  }, [open, task.output.length])

  const when =
    task.status === 'running'
      ? task.stopping
        ? 'Stopping…'
        : span(now - task.started)
      : task.status === 'failed'
        ? `Failed · ${ago(now - (task.ended ?? now))}`
        : task.status === 'stopped'
          ? `Stopped · ${ago(now - (task.ended ?? now))}`
          : `Took ${span((task.ended ?? now) - task.started)} · ${ago(now - (task.ended ?? now))}`

  return (
    <div className="yl-task" data-flip={task.id} data-status={task.status}>
      <div className="yl-task__row">
        <button
          className="yl-task__main"
          aria-expanded={prints ? open : undefined}
          disabled={!prints && !chat}
          onClick={() => (prints ? onToggle() : askTab({ page: `chat:${chat}` }))}
        >
          <span className="yl-row__icon yl-task__mark">
            <Mark task={task} />
            {prints && <ChevronIcon size={14} className="yl-row__chevron" />}
          </span>
          <span className="yl-task__text">
            <span className="yl-task__command" title={task.command}>
              {command}
            </span>
            <span className="yl-task__meta">
              <span className="yl-task__from">{task.from}</span>
              <span className="yl-task__when">{when}</span>
              {task.problem && (
                <span
                  className="yl-task__from yl-prun__where"
                  role="alert"
                  data-tone="bad"
                  title={task.problem}
                >
                  {task.problem}
                </span>
              )}
            </span>
          </span>
        </button>
        {task.status === 'running' && (
          <button className="yl-task__stop" aria-label={`Stop ${command}`} onClick={onStop}>
            <StopIcon size={14} />
          </button>
        )}
      </div>
      <div className="yl-acc" data-open={(open && prints) || undefined}>
        <div className="yl-acc__inner">
          <div className="yl-task__out" ref={out}>
            {lines.map((line, i) => (
              <div key={task.output.length - lines.length + i} className="yl-task__line">
                {line}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
