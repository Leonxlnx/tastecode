/**
 * Agents and tasks (the Tasks tab): everything that works beside a chat, in one list. What runs
 * now on top, by chat and newest first: subagents, workflows, commands left running, and the runs
 * of schedules, which are chats of their own. Under it the to-do list the open chat's agent keeps,
 * then what ended, by day.
 *
 * Each row says what it is by its mark and its first word, then what is known of it, always in the
 * same order (features/work/words.ts); at its end stands how long, and how it ended. A command
 * opens in place to what it printed last; a subagent and a workflow open as a page with a way
 * back (Helper.tsx, Workflow.tsx). Subagents one message of yours started are one row once they
 * ended, when there were many.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatHelper } from '@yolren/contracts'
import { scriptOf, shownCommand } from '../chat/command-words'
import { askJump } from '../chat/navigator'
import { shortPaths } from '../chat/step-text'
import { useChatInfo, useCurrentChat, useSummary } from '../chat/store'
import { useAsks } from '../features/subagents/asked'
import { Clock } from '../features/subagents/parts'
import { stopHelpers } from '../features/subagents/store'
import { commandName, withoutPrinting } from '../features/work/commands'
import {
  endedByDay,
  runningByChat,
  type Batch,
  type ChatWork,
  type ScheduledRun,
  type Work,
} from '../features/work/list'
import { toolName } from '../features/work/names'
import {
  HelperMark,
  Progress,
  RunMark,
  TaskMark,
  useAccountName,
  useModelName,
} from '../features/work/parts'
import { clearHelpers, useWork } from '../features/work/store'
import { useWayBack } from '../features/work/wayBack'
import {
  doingOf,
  failureOf,
  HELPER_ENDS,
  helperFacts,
  helperKind,
  helperTitle,
  lasted,
  NEEDS_YOU,
  plural,
  QUEUED,
  STOPPING,
  taskEnd,
  taskKind,
} from '../features/work/words'
import { Flipping } from '../Flipping'
import { ChatIcon, HistoryIcon, StopIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { askTab } from '../tabAsk'
import { doingNow } from '../taskSteps'
import {
  clearFinished,
  isStep,
  oneLine,
  shownLine,
  stopTask,
  useTasksHeard,
  wantOutput,
  type Task,
} from '../tasks'
import { clockWords } from '../when'
import { HelperView } from './Helper'
import { Empty } from './parts'
import { Todos } from './Todos'
import '../styles/features/tasks.css'

const NONE: ReadonlySet<string> = new Set()
/** How long after the rows moved a press may still be meant for what stood there before. */
const SETTLED_MS = 800
/** A line longer than this has its paths by their ends: a command as a row's name, and under one. */
const LONG_NAME = 40
const LONG_LINE = 64

const shorter = (line: string, most: number) =>
  shownLine(line.length > most ? shortPaths(line) : line)

/** What a task is called, and its command where that says more: its agent's own words, else what
    its command does, else the command itself. */
function namesOf(task: Task, cwd: string): { title: string; command?: string } {
  // In one bounded line, without where its output goes: the hint and the opened row have all of it.
  const all = oneLine(shownCommand(task.runs ?? task.command, cwd, true))
  const line = withoutPrinting(all) || all
  const command = shorter(line, LONG_LINE)
  if (task.runs) return { title: shownLine(oneLine(task.command)), command }
  const tool = toolName(line)
  if (tool) return { title: tool }
  const name = commandName(all)
  return name ? { title: name, command } : { title: shorter(line, LONG_NAME) }
}

const openChat = (chat: string) => askTab({ page: `chat:${chat}` })
/** Also the chat it stands beside: in a small window the panel lies over that. */
function showInChat(chat: string, item?: string) {
  openChat(chat)
  if (item) askJump(chat, item)
}

export function TasksPane({ active, chat }: PaneProps) {
  const heard = useTasksHeard()
  const current = useCurrentChat()
  // A tab that goes out of sight keeps its own chat while it does.
  const [own, setOwn] = useState(current)
  const here = chat === undefined ? own : current
  if (own !== here) setOwn(here)
  const info = useChatInfo(here)
  const summary = useSummary(here)
  const work = useWork(here, active)
  const asks = useAsks(here, work.length, active)
  const [openIds, setOpenIds] = useState(NONE)
  const [whole, setWhole] = useState(NONE)
  const [page, setPage] = useState<{ beside: string | null; id: string } | null>(null)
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

  const shown = page?.beside === here ? work.find((one) => one.id === page.id) : undefined
  const leaveFor = useWayBack(body, shown !== undefined)
  if (shown?.helper && shown.chat)
    return (
      <HelperView
        chat={shown.chat}
        from={shown.chat === here ? undefined : shown.from}
        helper={shown.helper}
        active={active}
        onBack={() => setPage(null)}
      />
    )

  const todo = info?.tasks ?? []
  const chats = runningByChat(work, here)
  const count = chats.reduce((sum, { work }) => sum + work.length, 0)
  const days = endedByDay(work, here, now, asks, whole)
  const flip = (id: string) => {
    const next = new Set(openIds)
    if (!next.delete(id)) next.add(id)
    setOpenIds(next)
  }
  const toggle = (task: Task) => {
    if (!openIds.has(task.id) && task.status !== 'running') wantOutput(task.id)
    flip(task.id)
  }
  const open = (id: string) => {
    leaveFor(id)
    setPage({ beside: here, id })
  }
  /** `own`: its chat stands over it, or is the open one. */
  const row = (one: Work, own: boolean) =>
    one.task ? (
      <TaskRow
        key={one.id}
        task={one.task}
        here={here}
        from={own ? '' : one.from}
        open={openIds.has(one.id)}
        onToggle={toggle}
      />
    ) : one.run ? (
      <RunRow key={one.id} id={one.id} run={one.run} />
    ) : (
      <HelperRow
        key={one.id}
        id={one.id}
        chat={one.chat!}
        from={own ? '' : one.from}
        helper={one.helper}
        onOpen={open}
      />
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

  if (work.length === 0 && todo.length === 0)
    return (
      <div className="yl-pane__body">
        {heard && (
          <Empty
            title="Nothing running"
            detail="Subagents, workflows and commands left running show here, and the to-do list of the chat."
          />
        )}
      </div>
    )

  // With one chat at work, the open one, nothing has to be told apart.
  const alone = chats.length === 1 && chats[0]!.chat === here
  return (
    <div className="yl-pane__body yl-tasks__body" ref={body}>
      <Flipping
        className="yl-tasks"
        of={[
          ...chats.flatMap(({ chat, from, work }) => [
            alone ? '' : `chat ${chat ?? from}`,
            ...work.map((one) => one.id),
          ]),
          `todo:${todo.length}`,
          ...days.flatMap((group) => [group.key, ...group.rows.map((one) => one.id), group.more]),
        ].join(' ')}
        onLeave={leave}
        onSettle={settle}
      >
        {/* One list of them all: a row that ends is the same row, and keeps the keyboard's focus. */}
        {[
          count > 0 && (
            <div key="now" className="yl-tasks__head" data-flip="head now">
              <h3 className="yl-tasks__name">
                Running now <span className="yl-tasks__note">{count}</span>
              </h3>
              {alone && <StopSubagents of={chats[0]!} />}
            </div>
          ),
          ...chats.flatMap((group) => [
            !alone && <ChatHead key={`chat ${group.chat ?? group.from}`} of={group} here={here} />,
            ...group.work.map((one) => row(one, true)),
          ]),
          todo.length > 0 && (
            <Todos
              key={`todo ${here}`}
              tasks={todo}
              busy={summary?.state === 'running' || summary?.state === 'waiting'}
            />
          ),
          ...days.flatMap((group, at) => [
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
                    if (e.detail !== 0 && performance.now() - moved.current <= SETTLED_MS) return
                    clearFinished()
                    clearHelpers()
                  }}
                >
                  Clear finished
                </button>
              )}
            </div>,
            ...group.rows.map((one) =>
              'helpers' in one ? (
                <BatchRow key={one.id} batch={one} open={openIds.has(one.id)} onFlip={flip}>
                  {(each) => row(each, true)}
                </BatchRow>
              ) : (
                row(one, one.chat === here)
              ),
            ),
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

/** Ends the subagents and workflows of a chat, where there are several: its commands go on. */
function StopSubagents({ of }: { of: ChatWork }) {
  const helpers = of.work.flatMap(({ helper }) => (helper?.stops ? [helper] : []))
  const ending = helpers.every((helper) => helper.stopping)
  if (!of.chat || helpers.length < 2) return null
  return (
    <button
      className="yl-textbtn yl-tasks__clear"
      disabled={ending}
      onClick={() => stopHelpers(of.chat!, helpers)}
    >
      {ending ? STOPPING : 'Stop subagents'}
    </button>
  )
}

/** A chat over what runs beside it, once several have something. It leads to that chat. */
function ChatHead({ of, here }: { of: ChatWork; here: string | null }) {
  const own = of.chat !== undefined && of.chat === here
  const words = (
    <>
      <span className="f-work__mark">
        {of.work[0]?.run ? <HistoryIcon size={14} /> : <ChatIcon size={14} />}
      </span>
      <span className="f-work__chatname">{own ? 'This chat' : of.from}</span>
      {of.work.length > 1 && <span className="yl-tasks__note">{of.work.length}</span>}
    </>
  )
  return (
    <div className="f-work__chat" data-flip={`chat ${of.chat ?? of.from}`}>
      {own || of.chat === undefined ? (
        <h4 className="f-work__chatline">{words}</h4>
      ) : (
        <h4>
          <button
            className="f-work__chatline yl-hov"
            title={`Open the chat “${of.from}”`}
            onClick={() => openChat(of.chat!)}
          >
            {words}
          </button>
        </h4>
      )}
      <StopSubagents of={of} />
    </div>
  )
}

/** What is known of a row, after what kind of thing it is. `chat`: whose it is, where nothing over
    it says so. */
function Facts({
  kind,
  facts,
  command,
  chat,
}: {
  kind: string
  facts?: readonly string[]
  command?: string | undefined
  chat?: string
}) {
  return (
    <span className="f-work__facts">
      <span>
        <span className="f-work__kind">{kind}</span>
        {facts?.map((fact) => ` · ${fact}`)}
        {command && (
          <>
            {' · '}
            <code>{command}</code>
          </>
        )}
      </span>
      {chat && (
        <span className="f-work__of">
          {' · '}
          <ChatIcon size={12} /> {chat}
        </span>
      )}
    </span>
  )
}

/** A row's text: its name and, at the end, its time; under that what is known of it; then a line
    for what it does now, or why it failed. */
function Words({
  title,
  hint,
  when,
  end,
  children,
  line,
}: {
  title: string
  hint?: string
  when: ReactNode
  end?: string
  children: ReactNode
  line?: ReactNode
}) {
  return (
    <span className="yl-task__text">
      <span className="yl-task__first">
        <span className="yl-task__command" title={hint ?? title}>
          {title}
        </span>
        <span className="yl-task__when" data-end={end}>
          {when}
        </span>
      </span>
      {children}
      {line}
    </span>
  )
}

const Line = ({ words, bad, alert }: { words: string; bad?: boolean; alert?: boolean }) => (
  <span
    className="f-work__line"
    data-bad={bad || undefined}
    title={words}
    {...(alert ? { role: 'alert' } : {})}
  >
    {words}
  </span>
)

/** How it ended and how long it took: "Done · 48s". */
const endWords = (how: string, ms: number | undefined) =>
  [how, lasted(ms)].filter(Boolean).join(' · ')

/* ---------- A subagent, a workflow ---------- */

const HelperRow = memo(function HelperRow({
  id,
  chat,
  from,
  helper,
  onOpen,
}: {
  id: string
  chat: string
  from: string
  helper: ChatHelper
  onOpen: (id: string) => void
}) {
  const live = helper.state === 'running'
  const agent = useSummary(chat)?.agent
  const account = useAccountName(helper)
  const title = helperTitle(helper)
  const failure = failureOf(helper)
  const doing = live && !helper.needs && !helper.queued ? doingOf(helper) : ''
  const when = !live ? (
    endWords(HELPER_ENDS[helper.state as 'done'], helper.ms)
  ) : helper.stopping ? (
    STOPPING
  ) : helper.needs ? (
    NEEDS_YOU
  ) : helper.queued ? (
    QUEUED
  ) : (
    <Clock since={helper.at} />
  )
  return (
    <div
      className="yl-task f-work"
      data-flip={id}
      data-status={helper.state}
      data-past={live ? undefined : ''}
    >
      <div className="yl-task__row">
        <button className="yl-task__main" data-row={id} onClick={() => onOpen(id)}>
          <HelperMark helper={helper} agent={agent} />
          <Words
            title={title}
            when={when}
            end={live && helper.needs && !helper.stopping ? 'needs' : helper.state}
            line={
              helper.problem ? (
                <Line words={helper.problem} bad alert />
              ) : failure ? (
                <Line words={failure.line} />
              ) : live && helper.workflow ? (
                <span className="f-work__line f-work__line--bar">
                  <Progress of={helper.workflow} />
                  <span>{doing}</span>
                </span>
              ) : (
                doing && <Line words={doing} />
              )
            }
          >
            <Facts kind={helperKind(helper)} facts={helperFacts(helper, account)} chat={from} />
          </Words>
        </button>
        <span className="f-work__tools">
          {helper.stops && !helper.stopping && (
            <button
              className="f-work__tool yl-hov"
              aria-label={`Stop ${title}`}
              title="Stop"
              onClick={() => stopHelpers(chat, [helper])}
            >
              <StopIcon size={14} />
            </button>
          )}
          <button
            className="f-work__tool yl-hov"
            aria-label={`Show ${title} in the chat`}
            title="Show in chat"
            onClick={() => showInChat(chat, helper.item)}
          >
            <ChatIcon size={14} />
          </button>
        </span>
      </div>
    </div>
  )
})

/** A run of a schedule that goes on: a chat of its own, which it opens. */
function RunRow({ id, run }: { id: string; run: ScheduledRun }) {
  const model = useModelName(run.agent, run.model)
  return (
    <div className="yl-task f-work" data-flip={id} data-status="running">
      <div className="yl-task__row">
        <button className="yl-task__main" onClick={() => openChat(run.chat)}>
          <RunMark run={run} />
          <Words
            title={run.name}
            when={run.needs ? NEEDS_YOU : <Clock since={run.at} />}
            end={run.needs ? 'needs' : 'running'}
          >
            <Facts kind="Scheduled chat" facts={[model, run.step ?? ''].filter(Boolean)} />
          </Words>
        </button>
      </div>
    </div>
  )
}

/** Many subagents one of your messages started, all ended: one row, which opens to each. */
function BatchRow({
  batch,
  open,
  onFlip,
  children,
}: {
  batch: Batch
  open: boolean
  onFlip: (id: string) => void
  children: (one: Work) => ReactNode
}) {
  const agent = useSummary(batch.chat)?.agent
  const [made, setMade] = useState(open)
  if (open && !made) setMade(true)
  const first = batch.helpers[0]!.helper!
  const total = batch.helpers.length
  const flows = batch.helpers.filter((one) => one.helper?.workflow).length
  return (
    <div
      className="yl-task f-work"
      data-flip={batch.id}
      data-status={batch.failed ? 'failed' : 'done'}
      data-past=""
    >
      <div className="yl-task__row">
        <button className="yl-task__main" aria-expanded={open} onClick={() => onFlip(batch.id)}>
          <span className="f-work__fold">
            <HelperMark helper={{ ...first, state: 'done' }} agent={agent} />
            <ChevronIcon size={14} className="yl-row__chevron" />
          </span>
          <Words
            title={
              flows && flows < total
                ? `${plural(total - flows, 'subagent')} and ${plural(flows, 'workflow')}`
                : plural(total, flows ? 'workflow' : 'subagent')
            }
            when={batch.failed ? `${batch.failed} failed` : 'Done'}
            end={batch.failed ? 'failed' : 'done'}
          >
            {batch.text && <Line words={`For “${batch.text}”`} />}
          </Words>
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">{made && batch.helpers.map(children)}</div>
      </div>
    </div>
  )
}

/* ---------- A task ---------- */

/** Drawn again only when something of it changed: what one task prints must not cost more with
    each one the list has kept. */
const TaskRow = memo(function TaskRow({
  task,
  here,
  from,
  open,
  onToggle,
}: {
  task: Task
  here: string | null
  from: string
  open: boolean
  onToggle: (task: Task) => void
}) {
  const live = task.status === 'running'
  const { title, command } = namesOf(task, useSummary(task.chat ?? null)?.cwd ?? '')
  const doing = live && !task.stopping ? doingNow(task.output) : ''
  const line = task.problem ? (
    <Line words={task.problem} bad alert />
  ) : task.unseen ? (
    <Line words="Ended while the app was closed" />
  ) : !live && task.why ? (
    <Line words={task.why} />
  ) : (
    doing && <Line words={doing} />
  )
  // Once opened, what it opened to stays, so it folds away with the row.
  const [made, setMade] = useState(open)
  if (open && !made) setMade(true)

  return (
    <div
      className="yl-task f-work"
      data-flip={task.id}
      data-status={task.status}
      data-past={live ? undefined : ''}
    >
      <div className="yl-task__row">
        <button className="yl-task__main" aria-expanded={open} onClick={() => onToggle(task)}>
          <span className="f-work__fold">
            <TaskMark task={task} />
            <ChevronIcon size={14} className="yl-row__chevron" />
          </span>
          <Words
            title={title}
            hint={oneLine(task.runs ?? task.command)}
            when={
              task.stopping ? (
                STOPPING
              ) : live ? (
                <Clock since={task.started} />
              ) : (
                endWords(
                  taskEnd(task),
                  task.unseen ? undefined : (task.ended ?? task.started) - task.started,
                )
              )
            }
            end={task.status}
            line={line}
          >
            <Facts kind={taskKind(task)} command={command} chat={from} />
          </Words>
        </button>
        {live && !task.stopping && (task.live || task.chat === undefined) && (
          <span className="f-work__tools">
            <button
              className="f-work__tool yl-hov"
              aria-label={`Stop ${title}`}
              title="Stop"
              onClick={() => stopTask(task.id)}
            >
              <StopIcon size={14} />
            </button>
          </span>
        )}
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          {made && <Detail task={task} here={here} line={command ?? title} />}
        </div>
      </div>
    </div>
  )
})

/** What a row opens to: the command (the shell it went through stays in the hint), what it printed
    last, when it ran, and the way to it in its chat. */
function Detail({ task, here, line }: { task: Task; here: string | null; line: string }) {
  const out = useRef<HTMLDivElement>(null)
  const listed = useSummary(task.chat ?? null) !== null
  const all = scriptOf(task.runs ?? task.command)
  const last = task.output.at(-1)

  useLayoutEffect(() => {
    const el = out.current
    if (el) el.scrollTop = el.scrollHeight
  }, [last, task.output.length])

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
        {listed && (task.chat !== here || task.step || task.item) && (
          <button
            className="yl-textbtn yl-task__show"
            onClick={() => showInChat(task.chat!, task.step ?? task.item)}
          >
            Show in chat
          </button>
        )}
      </div>
    </div>
  )
}
