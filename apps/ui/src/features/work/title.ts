/** What something that works beside a chat is called, wherever it stands in a list. */
import { shownCommand } from '../../chat/command-words'
import { oneLine, shownLine, type Task } from '../../tasks'
import { commandLabel, withoutPrinting } from './commands'
import type { Work } from './list'
import { toolName } from './names'
import { helperTitle } from './words'

/** Kinds whose line is what the agent said of it, where no command stands beside that. */
const SAID: readonly (Task['kind'] | undefined)[] = ['monitor', 'tool', 'agent', 'workflow']

/** A task by its agent's own words, else by what its command does or runs. The command itself is in
    the hint and in the opened row of the Tasks tab only. `cwd`: the folder of its chat. */
export function taskTitle(task: Task, cwd: string): string {
  if (task.runs) return shownLine(oneLine(task.command))
  // Line by line: where one ends, so does its command.
  const all = shownCommand(task.command, cwd, true).slice(0, 4000).split(/\r?\n/)
  const line = all.map(oneLine).join('\n').trim()
  const tool = toolName(withoutPrinting(line) || line)
  return tool ?? shownLine(SAID.includes(task.kind) ? oneLine(line) : commandLabel(line))
}

export const workTitle = (work: Work, cwd: string): string =>
  work.task ? taskTitle(work.task, cwd) : work.run ? work.run.name : helperTitle(work.helper)
