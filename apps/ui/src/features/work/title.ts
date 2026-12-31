/** What something that works beside a chat is called, wherever it stands in a list. */
import { shownCommand } from '../../chat/command-words'
import { oneLine, shownLine, type Task } from '../../tasks'
import { commandLabel, withoutPrinting } from './commands'
import type { Work } from './list'
import { toolName } from './names'
import { helperTitle } from './words'

/** A task by its agent's own words, else by what its command does or runs. The command itself is in
    the hint and in the opened row of the Tasks tab only. `cwd`: the folder of its chat. */
export function taskTitle(task: Task, cwd: string): string {
  if (task.runs) return shownLine(oneLine(task.command))
  const all = oneLine(shownCommand(task.command, cwd, true))
  return toolName(withoutPrinting(all) || all) ?? shownLine(commandLabel(all))
}

export const workTitle = (work: Work, cwd: string): string =>
  work.task ? taskTitle(work.task, cwd) : work.run ? work.run.name : helperTitle(work.helper)
