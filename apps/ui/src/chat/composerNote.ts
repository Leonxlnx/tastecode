/** The one note the chat box shows above its card, if any. */
export type ComposerNote = 'cant-run' | 'example' | 'switch-failed' | null

/**
 * Which note wins when more than one applies: the box has room for one.
 * - `agent`: the model's agent is known and can send it.
 * - `runner`: the agents have named the agent that would run the model.
 * - `example`: the project is an example, with nothing on disk.
 * - `switchFailed`: git refused the branch this new chat's folder was asked to switch to.
 */
export function composerNote(at: {
  agent: boolean
  runner: boolean
  example: boolean
  switchFailed: boolean
}): ComposerNote {
  if (!at.agent) return at.runner ? 'cant-run' : null
  if (at.example) return 'example'
  return at.switchFailed ? 'switch-failed' : null
}
