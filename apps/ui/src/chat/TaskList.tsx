/**
 * The agent's to-do list, over the chat box and in the panel's Info: one drawing for both, with the
 * task it is on marked and always in view. Styles: styles/chat.css (.yl-plan__*).
 */
import { useEffect, useRef } from 'react'
import type { ChatTask } from '@yolren/contracts'
import { RunningIcon, TaskDoneIcon, TaskOpenIcon } from '../icons'

/** Where the agent is in its list: the task it says it is on, else the first that is still to do
    (an agent between two tasks names none). -1: all are done. */
export function taskAt(tasks: readonly ChatTask[]) {
  const on = tasks.findIndex((task) => task.state === 'running')
  return on >= 0 ? on : tasks.findIndex((task) => task.state !== 'done')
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
      const rows = [...box.children] as HTMLElement[]
      const topOf = (one: HTMLElement) => one.offsetTop - rows[0]!.offsetTop
      const top = topOf(row)
      const room = box.clientHeight - row.offsetHeight
      if (top < box.scrollTop || top > box.scrollTop + room) bring = true
      if (!bring) return
      // From the start of a row: none is cut through at the top.
      const from = top - Math.max(0, room / 2)
      const start = rows.findLast((one) => topOf(one) <= from)
      box.scrollTop = start ? topOf(start) : 0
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
          <span className="yl-plan__mark">
            <span key={task.state} className="yl-plan__pop">
              {task.state === 'done' ? (
                <TaskDoneIcon />
              ) : task.state === 'running' && busy ? (
                <RunningIcon kind="chase" />
              ) : (
                <TaskOpenIcon />
              )}
            </span>
          </span>
          <span className="yl-plan__text">{task.text}</span>
        </li>
      ))}
    </ol>
  )
}
