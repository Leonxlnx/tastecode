/**
 * Folders of projects and the context of both (the sidebar, the context sheet, a chat's info),
 * answered from TasteCode's server (`folders.*`, `contexts.*`), which keeps them. A server that
 * doesn't know them keeps none: the window then offers no such part.
 */
import type { Context, ContextPlace, Contexts, ProjectFolders } from '@harness/contracts'
import type {
  ContextOf,
  FoldersClientMessage,
  FoldersState,
  ProjectContext,
  ProjectFolder,
} from '@yolren/contracts'
import type { Connection, Emit } from '../core/types'

export type { FoldersClientMessage }

/** How long after a failed reading it is tried again. */
const AGAIN_MS = 5_000

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const folderOf = (one: ProjectFolders['folders'][number]): ProjectFolder => ({
  id: one.id,
  name: one.name,
  ...(one.parentId === undefined ? {} : { parent: one.parentId }),
  ...(one.icon === undefined ? {} : { icon: one.icon }),
  ...(one.color === undefined ? {} : { color: one.color }),
})
const ofPlace = (place: ContextPlace): ContextOf =>
  'folderId' in place ? { folder: place.folderId } : { project: place.projectPath }
const placeOf = (of: ContextOf): ContextPlace =>
  'folder' in of ? { folderId: of.folder } : { projectPath: of.project }
const contextOf = ({ place, text, files }: Context): ProjectContext => ({
  of: ofPlace(place),
  text,
  files,
})

export function createFoldersService(deps: { connection: Connection; emit: Emit }) {
  const { connection, emit } = deps
  let state: FoldersState = {
    known: false,
    available: true,
    folders: [],
    places: {},
    contexts: [],
    answered: 0,
  }
  let watching = false
  let failures = 0
  let again: ReturnType<typeof setTimeout> | undefined

  const say = (change: Partial<FoldersState>) => {
    state = { ...state, ...change }
    if (watching) emit({ type: 'folders.state', state })
  }
  const foldersAre = ({ folders, places }: ProjectFolders) => ({
    folders: folders.map(folderOf),
    places: Object.fromEntries(places.map((one) => [one.projectPath, one.folderId])),
  })
  const contextsAre = ({ contexts }: Contexts) => ({ contexts: contexts.map(contextOf) })

  const read = () => {
    clearTimeout(again)
    Promise.all([connection.request('folders.list', {}), connection.request('contexts.list', {})])
      .then(([folders, contexts]) =>
        say({ known: true, available: true, ...foldersAre(folders), ...contextsAre(contexts) }),
      )
      .catch((error: unknown) => {
        // Without them the sidebar is as it was before there were any.
        if (/unknown method|method not found/i.test(message(error)))
          return say({ known: true, available: false })
        // Too busy to answer, for one. Until they are read nothing is offered that could be saved
        // over them.
        again = setTimeout(read, AGAIN_MS)
      })
  }
  /** The server tells every change by itself, before it answers: `run` only asks. What the window
      showed already is taken back by saying again what there is. */
  const act = async (run: () => Promise<Partial<FoldersState> | void>, ask?: number) => {
    let change: Partial<FoldersState>
    try {
      change = (await run()) ?? {}
    } catch (error) {
      failures += 1
      change = {
        failed: { n: failures, why: message(error), ...(ask === undefined ? {} : { ask }) },
      }
    }
    say({ ...change, answered: state.answered + 1 })
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('folders.changed', (all) => say(foldersAre(all)))
  connection.on('contexts.changed', (all) => say(contextsAre(all)))
  connection.onResync(() => {
    if (watching) read()
  })

  return {
    handle(asked: FoldersClientMessage) {
      switch (asked.type) {
        case 'folders.watch': {
          const again = watching
          watching = true
          if (again) say({})
          if (!again || !state.known) read()
          return
        }
        case 'folders.save': {
          const { parent, ...folder } = asked.folder
          const { ask, projects } = asked
          return void act(async () => {
            const { id } = await connection.request('folders.save', {
              ...folder,
              ...(parent === undefined ? {} : { parentId: parent }),
            })
            if (projects?.length)
              await connection.request('folders.move', { projectPaths: projects, into: id })
            return ask === undefined ? undefined : { made: { ask, id } }
          }, ask)
        }
        case 'folders.move':
          return void act(async () => {
            await connection.request('folders.move', {
              folderId: asked.folder,
              into: asked.into,
              ...(asked.before === undefined ? {} : { before: asked.before }),
            })
          })
        case 'folders.place':
          return void act(async () => {
            await connection.request('folders.move', {
              projectPaths: asked.projects,
              into: asked.into,
            })
          })
        case 'folders.remove':
          return void act(async () => {
            await connection.request('folders.remove', { id: asked.folder })
          })
        case 'folders.context': {
          const { of, text, files } = asked.context
          return void act(async () => {
            await connection.request('contexts.save', { place: placeOf(of), text, files })
            return { saved: asked.ask }
          }, asked.ask)
        }
      }
    },
  }
}
