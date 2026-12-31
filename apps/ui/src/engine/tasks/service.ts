/**
 * The `tasks.*` messages: the background work agents left running (a local server, a
 * watcher), as TasteCode's server reports it (`backgroundTasks.list` and `.changed`), named
 * by its chat, and a Stop for one (`backgroundTasks.stop`). Nothing here looks at a
 * provider: the server lists whatever any agent reports.
 */
import type { BackgroundTaskRow, EndedTaskRow, TasksClientMessage } from '@yolren/contracts'
import { plainOutput } from '../chat/ansi'
import { failureOf } from '../chat/failure'
import type { ResultOf } from '../core/dev'
import type { Connection, Emit, ProjectsStore } from '../core/types'

type ServerTask = ResultOf<'backgroundTasks.list'>['tasks'][number]
type ServerEnd = NonNullable<ResultOf<'backgroundTasks.list'>['ended']>[number]

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

export function createTasksService(deps: {
  connection: Pick<Connection, 'request' | 'on' | 'onResync'>
  projects: Pick<ProjectsStore, 'session' | 'subscribe'>
  /** A chat the window made has another id here than on the server, for good. */
  chats: { uiOf(thread: string): string; threadOf(ui: string): string | undefined }
  emit: Emit
}) {
  const { connection, projects, chats, emit } = deps
  let watching = false
  let tasks: ServerTask[] = []
  let told = ''

  const rows = (): BackgroundTaskRow[] =>
    tasks.map((task) => ({
      threadId: chats.uiOf(task.threadId),
      id: task.id,
      description: task.description,
      chat: projects.session(task.threadId)?.session.title || 'A chat',
      startedAt: task.startedAt,
      ...(task.kind ? { kind: task.kind } : {}),
      ...(task.command ? { command: task.command } : {}),
      ...(task.itemId ? { item: task.itemId } : {}),
    }))

  const endRow = ({ threadId, id, endedAt, how, exitCode, output }: ServerEnd): EndedTaskRow => {
    const printed = output && plainOutput(output)
    const why = how === 'failed' ? failureOf('command', printed) : undefined
    return {
      threadId: chats.uiOf(threadId),
      id,
      endedAt,
      ...(how ? { how } : {}),
      ...(exitCode === undefined ? {} : { code: exitCode }),
      ...(why ? { why } : {}),
      ...(printed ? { output: printed } : {}),
    }
  }

  const tell = (ended: readonly ServerEnd[] = []) => {
    if (!watching) return
    const list = rows()
    const key = JSON.stringify(list)
    if (key === told && !ended.length) return
    told = key
    emit({
      type: 'tasks.list',
      tasks: list,
      ...(ended.length ? { ended: ended.map(endRow) } : {}),
    })
  }

  connection.on('backgroundTasks.changed', (pushed) => {
    tasks = pushed.tasks
    tell(pushed.ended)
  })
  // A chat renamed, or one the list hadn't named yet.
  projects.subscribe(() => {
    if (tasks.length) tell()
  })

  async function read(): Promise<void> {
    let ended: ServerEnd[] | undefined
    try {
      ;({ tasks, ended } = await connection.request('backgroundTasks.list', {}))
    } catch {
      // An older server has none to list; on a lost connection the ones known still stand.
    }
    tell(ended)
  }

  // What ended or began while the connection was down was pushed to nobody, and a server
  // that started again knows none of them.
  connection.onResync(() => {
    if (!watching) return
    told = ''
    void read()
  })

  return {
    handle(ask: TasksClientMessage): void {
      if (ask.type === 'tasks.watch') {
        watching = true
        told = ''
        void read()
        return
      }
      const { threadId, taskId } = ask
      const thread = chats.threadOf(threadId) ?? threadId
      connection.request('backgroundTasks.stop', { threadId: thread, taskId }).then(
        // The list says whether it ended: a task the server no longer knew is off it.
        () => void read(),
        (cause: unknown) =>
          emit({ type: 'tasks.stopFailed', threadId, taskId, error: message(cause) }),
      )
    },
  }
}
