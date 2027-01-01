/**
 * The agent's to-do list, as far as it is about the newest message. An agent keeps one list for as
 * long as its session goes on: after a few days the finished tasks of every request before stood
 * over the two that the last one is about. What was finished as the person sent the chat's newest
 * message is left out. An agent that goes on by itself is no message.
 *
 * Agents give their tasks no ids. A task is told by its words, and one of several with the same
 * words by which of them it is, counted from the top.
 */
import type { ChatTask } from '@yolren/contracts'

/** The tasks with what tells each from the others. */
function named(tasks: readonly ChatTask[]): Array<{ task: ChatTask; name: string }> {
  const counted = new Map<string, number>()
  return tasks.map((task) => {
    const nth = (counted.get(task.text) ?? 0) + 1
    counted.set(task.text, nth)
    return { task, name: `${nth} ${task.text}` }
  })
}

export class ToDo {
  /** The list as the agent said it last, whole. */
  private tasks: readonly ChatTask[] = []
  /** What was finished as the newest message was sent. */
  private before = new Set<string>()

  /** The person said something: what is finished by now was about what they said before. */
  asked(): void {
    this.before = new Set(
      named(this.tasks).flatMap(({ task, name }) => (task.state === 'done' ? [name] : [])),
    )
  }

  /** The list as it stood when the newest message was sent, told by itself: that message is
      further back than what was read of the chat's log. */
  stood(tasks: readonly ChatTask[]): void {
    this.tasks = tasks
    this.asked()
  }

  /** The agent says its list: what of it is about the newest message. */
  told(tasks: readonly ChatTask[]): ChatTask[] {
    this.tasks = tasks
    const now = named(tasks)
    // A list that has few of them left is another one, made for what was asked since: that one of
    // its tasks is worded as an old one ("Run the tests") says nothing.
    const here = now.filter(({ name }) => this.before.has(name)).length
    if (here * 2 < this.before.size) this.before.clear()
    // One that was opened again is about the newest message, also when it is finished again.
    for (const { task, name } of now) if (task.state !== 'done') this.before.delete(name)
    return now.flatMap(({ task, name }) => (this.before.has(name) ? [] : [task]))
  }
}
