/**
 * The agent's to-do list. In the panel (`TaskList`) it is all of it in the agent's order, with the
 * task it is on marked and always in view. Over the chat box (`TasksCard`) it is one line that says
 * the task it is on, and opens to the others. Styles: styles/chat.css (.yl-plan__*).
 */
import { useEffect, useRef, useState } from 'react'
import type { ChatTask } from '@yolren/contracts'
import { Flipping } from '../Flipping'
import { RunningIcon, TaskDoneIcon, TaskOpenIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { whenCut } from '../settings/cut'

/** Where the agent is in its list: the task it says it is on, else the first that is still to do
    (an agent between two tasks names none). -1: all are done. */
export function taskAt(tasks: readonly ChatTask[]) {
  const on = tasks.findIndex((task) => task.state === 'running')
  return on >= 0 ? on : tasks.findIndex((task) => task.state !== 'done')
}

function Mark({ state, busy }: { state: ChatTask['state']; busy: boolean }) {
  return (
    <span className="yl-plan__mark">
      <span key={state} className="yl-plan__pop">
        {state === 'done' ? (
          <TaskDoneIcon />
        ) : state === 'running' && busy ? (
          <RunningIcon kind="chase" />
        ) : (
          <TaskOpenIcon />
        )}
      </span>
    </span>
  )
}

/**
 * `shown`: the list can be seen (its card may be folded). `busy`: the agent is at work; at rest
 * nothing in the list turns.
 */
export function TaskList({
  tasks,
  shown = true,
  busy = true,
}: {
  tasks: readonly ChatTask[]
  shown?: boolean
  busy?: boolean
}) {
  const at = taskAt(tasks)
  // A long list scrolls in its card (chat.css): as the agent goes on to another task, that one
  // is brought to its middle if it isn't in it. The list's own scroll only, so the chat above it
  // never moves. While the card unfolds the list grows from nothing, so the task is kept in the
  // middle of whatever height there is, until you scroll the list yourself.
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const box = list.current
    if (!shown || at < 0 || !box) return
    let bring = false
    const place = () => {
      const row = box.children[at]
      if (!(row instanceof HTMLElement)) return
      const top = row.offsetTop - (box.firstElementChild as HTMLElement).offsetTop
      const room = box.clientHeight - row.offsetHeight
      if (top < box.scrollTop || top > box.scrollTop + room) bring = true
      if (bring) box.scrollTop = top - Math.max(0, room / 2)
    }
    place()
    const sizes = new ResizeObserver(place)
    const leave = () => sizes.disconnect()
    sizes.observe(box)
    const byHand = ['wheel', 'pointerdown', 'keydown'] as const
    for (const kind of byHand) box.addEventListener(kind, leave, { passive: true })
    return () => {
      leave()
      for (const kind of byHand) box.removeEventListener(kind, leave)
    }
  }, [at, shown])
  return (
    <ol className="yl-plan__list" ref={list}>
      {tasks.map((task, i) => (
        <li
          key={i}
          className="yl-plan__task"
          data-state={task.state}
          aria-current={i === at ? 'step' : undefined}
        >
          <Mark state={task.state} busy={busy} />
          <span className="yl-plan__text">{task.text}</span>
        </li>
      ))}
    </ol>
  )
}

const OPEN_KEY = 'yolren.chat.tasks'

/** In the order they matter: what runs, what comes next, what is done. */
const ORDER = { running: 0, pending: 1, done: 2 }

/**
 * The list over the chat box while the agent works on it. Its line is the task the agent is on and
 * which one of them that is; opened, the others stand under it and the line stays as it is, so
 * nothing is said twice. It is as high with a task more done. `busy`: the agent is at work.
 */
export function TasksCard({ tasks, busy }: { tasks: readonly ChatTask[]; busy: boolean }) {
  const [chosen, setChosen] = useState(() => localStorage.getItem(OPEN_KEY) === 'open')
  const at = taskAt(tasks)
  // With all of them done the last one stays, with its check.
  const now = tasks[at < 0 ? tasks.length - 1 : at]
  if (!now) return null
  const counted = new Map<string, number>()
  const others = tasks
    .map((task) => {
      // Agents give their tasks no ids: one of several with the same words is told by its turn.
      const nth = (counted.get(task.text) ?? 0) + 1
      counted.set(task.text, nth)
      return { task, key: `${nth} ${task.text}` }
    })
    .filter(({ task }) => task !== now)
    .sort((a, b) => ORDER[a.task.state] - ORDER[b.task.state])
  const done = tasks.filter((task) => task.state === 'done').length
  const open = chosen && others.length > 0
  return (
    <section className="yl-plan" aria-label="Tasks">
      <button
        className="yl-plan__head yl-hov"
        aria-expanded={others.length > 0 ? open : undefined}
        disabled={others.length === 0}
        onClick={() => {
          localStorage.setItem(OPEN_KEY, open ? 'folded' : 'open')
          setChosen(!open)
        }}
      >
        {/* Between two tasks the agent names none as running; the work goes on. */}
        <Mark state={at >= 0 && busy ? 'running' : now.state} busy={busy} />
        <span key={now.text} className="yl-plan__now" {...whenCut(now.text)}>
          {now.text}
        </span>
        {others.length > 0 && (
          <>
            <span className="yl-plan__count">
              {Math.min(done + 1, tasks.length)} of {tasks.length}
            </span>
            <ChevronIcon className="yl-tl__chev" size={14} />
          </>
        )}
      </button>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <Flipping of={others.map(({ key }) => key).join('\n')} className="yl-plan__others">
            <ol className="yl-plan__list">
              {others.map(({ task, key }) => (
                <li key={key} className="yl-plan__task" data-state={task.state} data-flip={key}>
                  <Mark state={task.state} busy={busy} />
                  <span className="yl-plan__text" {...whenCut(task.text)}>
                    {task.text}
                  </span>
                </li>
              ))}
            </ol>
          </Flipping>
        </div>
      </div>
    </section>
  )
}
