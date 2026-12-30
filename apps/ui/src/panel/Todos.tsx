/**
 * The to-do list an agent keeps for its chat, in the Tasks tool: how far it is, the step it is at
 * marked and in view, the done ones quiet. A list that is all done folds to its line. (Info has
 * the list among the chat's facts, the chat over its box.)
 */
import { useState } from 'react'
import type { ChatTask } from '@yolren/contracts'
import { TaskList } from '../chat/TaskList'
import { ChevronIcon } from '../pages/NavIcons'

export function Todos({ tasks, busy }: { tasks: ChatTask[]; busy: boolean }) {
  const done = tasks.filter((task) => task.state === 'done').length
  const over = done === tasks.length
  /** What the person chose; until then a list that has something left is open. */
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? !over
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
          <TaskList tasks={tasks} shown={open} busy={busy} />
        </div>
      </div>
    </section>
  )
}
