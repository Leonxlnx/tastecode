/**
 * Memory (Settings, a chat's info and the line that says something was kept), answered from
 * TasteCode's server (`memories.*`), which keeps it. A server that doesn't know it keeps none: the
 * window then offers no such part.
 */
import type { Memories as Kept } from '@harness/contracts'
import type { MemoriesClientMessage, MemoriesState, Memory } from '@yolren/contracts'
import type { Connection, Emit } from '../core/types'

export type { MemoriesClientMessage }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** As the window has it. */
export const memoryOf = (
  one: Pick<Kept['memories'][number], 'id' | 'text'> & {
    projectPath?: string | undefined
    folderGone?: true | undefined
  },
): Memory => ({
  id: one.id,
  text: one.text,
  ...(one.projectPath === undefined ? {} : { project: one.projectPath }),
  ...(one.folderGone ? { gone: true } : {}),
})

export function createMemoriesService(deps: { connection: Connection; emit: Emit }) {
  const { connection, emit } = deps
  let on = true
  let list: Memory[] | undefined
  let available = true
  let saving = 0
  let failed: MemoriesState['failed']
  let watching = false

  const say = () => {
    if (!watching) return
    const memories: MemoriesState = {
      known: list !== undefined || !available,
      available,
      on,
      list: list ?? [],
      ...(saving ? { saving: true } : {}),
      ...(failed ? { failed } : {}),
    }
    emit({ type: 'memories.state', memories })
  }
  const accept = (kept: Kept) => {
    on = kept.on
    list = kept.memories.map(memoryOf)
    say()
  }
  const read = () => {
    connection.request('memories.list', {}).then(
      (kept) => {
        available = true
        failed = undefined
        accept(kept)
      },
      (error: unknown) => {
        if (/unknown method|method not found/i.test(message(error))) available = false
        else if (!list) failed = { what: 'read', why: message(error) }
        say()
      },
    )
  }
  /** The server tells every change of the list by itself, before it answers: `run` only asks. */
  const act = async (of: Omit<NonNullable<typeof failed>, 'why'>, run: () => Promise<unknown>) => {
    saving += 1
    failed = undefined
    say()
    try {
      await run()
    } catch (error) {
      failed = { ...of, why: message(error) }
    }
    saving -= 1
    say()
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('memories.changed', accept)
  connection.onResync(() => {
    if (watching) read()
  })

  return {
    handle(asked: MemoriesClientMessage) {
      switch (asked.type) {
        case 'memories.watch': {
          const again = watching
          watching = true
          if (again) say()
          // Asked again after a read that failed, it is read again.
          if (!again || !list) read()
          return
        }
        case 'memories.save': {
          const { id, text, project } = asked.memory
          const of = { what: 'save' as const, ...(id === undefined ? {} : { id }) }
          return void act(of, async () => {
            const kept = memoryOf(
              await connection.request('memories.save', {
                ...(id === undefined ? {} : { id }),
                text,
                ...(project === undefined ? {} : { projectPath: project }),
              }),
            )
            const all = list ?? []
            const before = all.find((one) => one.id === kept.id)
            // The push has it already, with more than the answer says.
            if (before?.text === kept.text && before.project === kept.project) return
            list = before ? all.map((one) => (one === before ? kept : one)) : [...all, kept]
          })
        }
        case 'memories.remove':
          return void act({ what: 'remove', id: asked.memory }, async () => {
            await connection.request('memories.remove', { id: asked.memory })
            list = (list ?? []).filter((one) => one.id !== asked.memory)
          })
        case 'memories.switch':
          return void act({ what: 'switch' }, async () => {
            await connection.request('memories.setOn', { on: asked.on })
            on = asked.on
          })
      }
    },
  }
}
