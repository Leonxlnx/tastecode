/**
 * Background tasks (tasks.ts) in the right panel, by time: what runs now on top, newest first;
 * the to-do list the open chat's agent keeps; then what ended, newest first, by day. A row opens
 * to what the task printed last, and leads to its place in the chat.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { scriptOf, shownCommand } from '../chat/command-words'
import { askJump } from '../chat/navigator'
import { shortPaths } from '../chat/step-text'
import { took, useChatInfo, useCurrentChat, useSummary } from '../chat/store'
import { runningLook } from '../chats'
import { Clock } from '../features/subagents/parts'
import { Flipping } from '../Flipping'
import { FailedIcon, RunningIcon, StopIcon } from '../icons'
import { CheckIcon, ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { askTab } from '../tabAsk'
import { doingNow } from '../taskSteps'
import { Empty } from './parts'
import { endedGroups, runningFirst } from './taskOrder'
import { Todos } from './Todos'
import {
  clearFinished,
  isStep,
  oneLine,
  shownLine,
  stopTask,
  useTasks,
  useTasksHeard,
  wantOutput,
  type Task,
} from '../tasks'
import { clockWords } from '../when'
import '../styles/features/tasks.css'

const NONE: ReadonlySet<string> = new Set()
/** How long after the rows moved a press may still be meant for what stood there before. */
const SETTLED_MS = 800
/** A line longer than this has its paths by their ends. */
const LONG = 64
/** What a task runs, in one bounded line: the hint and the opened row carry all of it. */
function lineOf(task: Task, cwd: string): string {
  const line = oneLine(shownCommand(task.command, cwd, true))
  return shownLine(line.length > LONG ? shortPaths(line) : line)
}

export function TasksPane({ active, chat }: PaneProps) {
  const tasks = useTasks()
  const heard = useTasksHeard()
  const current = useCurrentChat()
  // A tab that goes out of sight keeps its own chat while it does.
  const [own, setOwn] = useState(current)
  const here = chat === undefined ? own : current
  if (own !== here) setOwn(here)
  const info = useChatInfo(here)
  const summary = useSummary(here)
  const [openIds, setOpenIds] = useState(NONE)
  const [whole, setWhole] = useState(NONE)
  const [now, setNow] = useState(() => Date.now())
  const body = useRef<HTMLDivElement>(null)
  const place = useRef<{ row: string; top: number }[]>([])
  const moved = useRef(-Infinity)

  // The clocks run by themselves (Clock): this is for the days only.
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [active])

  const todo = info?.tasks ?? []
  const running = runningFirst(tasks)
  const groups = endedGroups(tasks, here, now, whole)
  const toggle = (task: Task) => {
    const next = new Set(openIds)
    if (next.delete(task.id)) return setOpenIds(next)
    if (task.status !== 'running') wantOutput(task.id)
    setOpenIds(next.add(task.id))
  }
  const row = (task: Task) => (
    <TaskRow key={task.id} task={task} here={here} open={openIds.has(task.id)} onToggle={toggle} />
  )

  // Read further down, the rows in view stay where they are while others come in over them.
  const leave = () => {
    const box = body.current
    place.current = []
    if (!box || box.scrollTop < 8) return
    const top = box.getBoundingClientRect().top
    for (const el of box.querySelectorAll<HTMLElement>('[data-past]')) {
      const at = el.getBoundingClientRect()
      if (at.bottom > top) place.current.push({ row: el.dataset['flip']!, top: at.top })
      if (place.current.length > 5) return
    }
  }
  const settle = () => {
    moved.current = performance.now()
    const box = body.current
    if (!box) return
    for (const was of place.current) {
      const el = box.querySelector(`[data-flip="${CSS.escape(was.row)}"][data-past]`)
      if (el) return void (box.scrollTop += el.getBoundingClientRect().top - was.top)
    }
  }

  if (tasks.length === 0 && todo.length === 0)
    return (
      <div className="yl-pane__body">
        {heard && (
          <Empty
            title="Nothing running"
            detail="Servers, watchers, builds and long commands show up here, and the to-do list of the chat."
          />
        )}
      </div>
    )

  return (
    <div className="yl-pane__body yl-tasks__body" ref={body}>
      <Flipping
        className="yl-tasks"
        of={[
          ...running.map((task) => task.id),
          `todo:${todo.length}`,
          ...groups.flatMap((group) => [
            group.key,
            ...group.tasks.map((task) => task.id),
            group.more,
          ]),
        ].join(' ')}
        onLeave={leave}
        onSettle={settle}
      >
        {/* One list of them all: a row that ends is the same row, and keeps the keyboard's focus. */}
        {[
          running.length > 0 && (
            <h3 key="now" className="yl-tasks__head" data-flip="head now">
              Running now <span className="yl-tasks__note">{running.length}</span>
            </h3>
          ),
          ...running.map(row),
          todo.length > 0 && (
            <Todos
              key={`todo ${here}`}
              tasks={todo}
              busy={summary?.state === 'running' || summary?.state === 'waiting'}
            />
          ),
          ...groups.flatMap((group, at) => [
            <div key={group.key} className="yl-tasks__head" data-flip={`head ${group.key}`}>
              <h3 className="yl-tasks__name">
                {group.whose ?? group.day}{' '}
                {group.whose && <span className="yl-tasks__note">{group.day}</span>}
              </h3>
              {at === 0 && (
                <button
                  className="yl-textbtn yl-tasks__clear"
                  onClick={(e) => {
                    // As a stopped task moves down, this comes to stand where its Stop was: a
                    // second press there is not meant for it, and it can't be taken back.
                    if (e.detail === 0 || performance.now() - moved.current > SETTLED_MS)
                      clearFinished()
                  }}
                >
                  Clear finished
                </button>
              )}
            </div>,
            ...group.tasks.map(row),
            group.more > 0 && (
              <button
                key={`more ${group.key}`}
                className="yl-textbtn yl-tasks__more"
                data-flip={`more ${group.key}`}
                onClick={() => setWhole(new Set(whole).add(group.key))}
              >
                Show {group.more} more
              </button>
            ),
          ]),
        ]}
      </Flipping>
    </div>
  )
}

function Mark({ task }: { task: Task }) {
  if (task.status === 'running') return <RunningIcon {...runningLook(`task:${task.id}`)} />
  if (task.status === 'failed') return <FailedIcon />
  if (task.status === 'stopped') return <StopIcon size={14} />
  // Nobody said how it went, so the row has no mark either: only its place, which the arrow
  // takes under the pointer.
  if (task.status === 'ended') return <span />
  return <CheckIcon size={14} />
}

/** How it ended and how long it took: "Took 48s", "Failed after 1m 12s"; "Ended after 48s" where
    only that is known. */
function endWords(task: Task): string {
  if (task.unseen) return 'Ended while the app was closed'
  const ms = (task.ended ?? task.started) - task.started
  const long = ms >= 1000 ? took(ms) : ''
  if (task.status === 'failed') return long ? `Failed after ${long}` : 'Failed'
  if (task.status === 'stopped') return long ? `Stopped after ${long}` : 'Stopped'
  if (task.status === 'ended') return long ? `Ended after ${long}` : 'Ended'
  return long ? `Took ${long}` : 'Done'
}

/** Drawn again only when something of it changed: what one task prints must not cost more with
    each one the list has kept. */
const TaskRow = memo(function TaskRow({
  task,
  here,
  open,
  onToggle,
}: {
  task: Task
  here: string | null
  open: boolean
  onToggle: (task: Task) => void
}) {
  const live = task.status === 'running'
  const command = lineOf(task, useSummary(task.chat ?? null)?.cwd ?? '')
  const from = task.chat !== undefined && task.chat === here ? '' : task.from
  const doing = live ? doingNow(task.output) : ''
  const said = live ? (doing ? [from, doing] : [task.from]) : [from]
  // Once opened, what it opened to stays, so it folds away with the row.
  const [made, setMade] = useState(open)
  if (open && !made) setMade(true)

  return (
    <div
      className="yl-task"
      data-flip={task.id}
      data-status={task.status}
      data-past={live ? undefined : ''}
    >
      <div className="yl-task__row">
        <button className="yl-task__main" aria-expanded={open} onClick={() => onToggle(task)}>
          <span className="yl-row__icon yl-task__mark">
            <Mark task={task} />
            <ChevronIcon size={14} className="yl-row__chevron" />
          </span>
          <span className="yl-task__text">
            <span className="yl-task__first">
              <span
                className="yl-task__command"
                data-words={task.runs ? '' : undefined}
                title={oneLine(task.command)}
              >
                {command}
              </span>
              <span className="yl-task__when">
                {live ? <Clock since={task.started} /> : clockWords(task.ended ?? task.started)}
              </span>
            </span>
            <span className="yl-task__meta">
              {task.problem ? (
                <span className="yl-task__bad" role="alert" title={task.problem}>
                  {task.problem}
                </span>
              ) : (
                <>
                  {task.stopping && <span className="yl-task__part">Stopping…</span>}
                  {!live && (
                    <span className="yl-task__part" data-end={task.status}>
                      {endWords(task)}
                    </span>
                  )}
                  {!live && task.why && (
                    <span className="yl-task__part yl-task__part--long" title={task.why}>
                      {task.why}
                    </span>
                  )}
                  {!task.stopping &&
                    said.map(
                      (part, at) =>
                        part && (
                          <span
                            key={at}
                            className="yl-task__part yl-task__part--long"
                            data-doing={part === doing ? '' : undefined}
                          >
                            {part}
                          </span>
                        ),
                    )}
                </>
              )}
            </span>
          </span>
        </button>
        {live && (task.live || task.chat === undefined) && (
          <button
            className="yl-task__stop"
            aria-label={`Stop ${command}`}
            onClick={() => stopTask(task.id)}
          >
            <StopIcon size={14} />
          </button>
        )}
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          {made && <Detail task={task} here={here} line={command} />}
        </div>
      </div>
    </div>
  )
})

/** What a row opens to: all of the command where the line has only a part of it (the shell it went
    through stays in the hint), what it printed last, when it ran, and the way to it in its chat. */
function Detail({ task, here, line }: { task: Task; here: string | null; line: string }) {
  const out = useRef<HTMLDivElement>(null)
  const listed = useSummary(task.chat ?? null) !== null
  const all = scriptOf(task.runs ?? task.command)
  const last = task.output.at(-1)

  useLayoutEffect(() => {
    const el = out.current
    if (el) el.scrollTop = el.scrollHeight
  }, [last, task.output.length])

  const show = () => {
    // Also the chat it stands beside: in a small window the panel lies over that.
    askTab({ page: `chat:${task.chat}` })
    if (task.step) askJump(task.chat!, task.step)
  }
  return (
    <div className="yl-task__detail">
      {all !== line && <code className="yl-task__all">{all}</code>}
      {task.output.length > 0 ? (
        <div className="yl-task__out" ref={out}>
          {task.output.map((text, at) => (
            <div key={at} className="yl-task__line">
              {text || ' '}
            </div>
          ))}
        </div>
      ) : (
        !task.reading && (
          <p className="yl-task__none">
            {task.status === 'running' && isStep(task)
              ? 'No output yet.'
              : 'Its output isn’t kept here.'}
          </p>
        )
      )}
      <div className="yl-task__facts">
        <span>
          {task.status === 'running' || task.unseen
            ? `Started ${clockWords(task.started)}`
            : `${clockWords(task.started)} to ${clockWords(task.ended ?? task.started)}`}
          {task.code ? ` · Exit code ${task.code}` : ''}
        </span>
        {listed && (task.chat !== here || task.step) && (
          <button className="yl-textbtn yl-task__show" onClick={show}>
            Show in chat
          </button>
        )}
      </div>
    </div>
  )
}
