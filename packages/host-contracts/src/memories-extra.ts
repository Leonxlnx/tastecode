/**
 * Memory: one short sentence each ("No em dashes.") that every agent is told, in one project or in
 * all of them. TasteCode's server keeps them (`memories.*` there), so every window and every agent
 * has the same ones.
 */
export type Memory = {
  id: number
  text: string
  /** The folder of the project it holds for. Absent: every project. */
  project?: string
  /** That folder is not there any more. */
  gone?: true
}

export type MemoriesState = {
  /** The list has been read. */
  known: boolean
  /** False where no server keeps any. */
  available: boolean
  /** Off: no agent is told, and nothing new is kept. What is there stays. */
  on: boolean
  /** In the order they were kept, those of all projects together. */
  list: Memory[]
  saving?: true
  /** Why the last of these didn't happen; `id`: the sentence it was about. */
  failed?: { what: 'read' | 'switch' | 'save' | 'remove'; id?: number; why: string }
}

export type MemoriesClientMessage =
  /** Reads them, and tells of every change from then on. */
  | { type: 'memories.watch' }
  /** Keeps a new one, or changes the one with this id: its words, and where it holds. */
  | { type: 'memories.save'; memory: { id?: number; text: string; project?: string } }
  | { type: 'memories.remove'; memory: number }
  | { type: 'memories.switch'; on: boolean }

export type MemoriesHostMessage = { type: 'memories.state'; memories: MemoriesState }
