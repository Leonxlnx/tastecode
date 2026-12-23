/**
 * Saved prompts: texts of yours kept under a name, put into the chat box from its `/` menu and
 * never sent by themselves. TasteCode's server keeps them (`savedPrompts.*` there), so every
 * window and every agent has the same ones.
 */
export type SavedPrompt = { id: string; name: string; text: string }

export type PromptsState = {
  /** The list has been read. */
  known: boolean
  /** False where no server keeps any. */
  available: boolean
  list: SavedPrompt[]
  saving?: boolean
  /** Why the last save, removal or read didn't happen. */
  failed?: string
}

export type PromptsClientMessage =
  /** Reads them, and tells of every change from then on. */
  | { type: 'prompts.watch' }
  /** Keeps a new one, or changes the one with this id. */
  | { type: 'prompts.save'; prompt: { id?: string; name: string; text: string } }
  | { type: 'prompts.remove'; id: string }

export type PromptsHostMessage = { type: 'prompts.state'; prompts: PromptsState }
