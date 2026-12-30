/**
 * The to-do list an agent keeps for its chat, in the Tasks tool: how far it is, the step it is at
 * marked and in view, the done ones quiet. A list that is all done folds to its line. (Info has
 * the list among the chat's facts, the chat over its box.)
 */
import { useLayoutEffect, useRef, useState } from 'react'
import type { ChatTask } from '@yolren/contracts'
import { RunningIcon, TaskDoneIcon, TaskOpenIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { reducedMotion } from '../pages/motion'

export function Todos({ tasks, busy }: { tasks: ChatTask[]; busy: boolean }) {
  const done = tasks.filter((task) => task.state === 'done').length
  const over = done === tasks.length
  /** What the person chose; until then a list that has something left is open. */
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? !over
  const list = useRef<HTMLOListElement>(null)
  const seen = useRef(false)
  const running = tasks.findIndex((task) => task.state === 'running')
  const at = running < 0 ? tasks.findIndex((task) => task.state !== 'done') : running

  useLayoutEffect(() => {
    const box = list.current
    const row = box?.children[at] as HTMLElement | undefined
    if (!box || !row || !open) return
    const top = row.offsetTop - box.offsetTop - (box.clientHeight - row.offsetHeight) / 2
    box.scrollTo?.({ top, behavior: seen.current && !reducedMotion() ? 'smooth' : 'instant' })
    seen.current = true
  }, [at, open])

  return (
    <section className="yl-todos" aria-label="To do" data-flip="todos">
      <button className="yl-tasks__head" aria-expanded={open} onClick={() => setChosen(!open)}>
        To do{' '}
        <span className="yl-tasks__note">
          {done} of {tasks.length}
        </span>
        <ChevronIcon size={12} className="yl-todos__chevron" />
        <span
          className="yl-limit__track yl-todos__bar"
          role="progressbar"
          aria-label="Done"
          aria-valuenow={done}
          aria-valuemin={0}
          aria-valuemax={tasks.length}
        >
          <span
            className="yl-limit__fill"
            style={{ width: `${(done / Math.max(1, tasks.length)) * 100}%` }}
          />
        </span>
      </button>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <ol className="yl-todos__list" ref={list}>
            {tasks.map((task, n) => (
              <li
                key={n}
                className="yl-todos__item"
                data-state={task.state}
                aria-current={n === at && busy ? 'step' : undefined}
              >
                <span className="yl-todos__mark">
                  {task.state === 'done' ? (
                    <TaskDoneIcon />
                  ) : task.state === 'running' && busy ? (
                    <RunningIcon kind="chase" />
                  ) : (
                    <TaskOpenIcon />
                  )}
                </span>
                <span className="yl-todos__text">{task.text}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}
