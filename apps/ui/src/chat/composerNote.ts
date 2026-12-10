/** The one note the chat box shows above its card, if any. */
export type ComposerNote = 'cant-run' | 'example' | 'switch-failed' | null

/**
 * Which note wins when more than one applies: the box has room for one. Git's reason for a
 * refused branch switch comes first: it answers what the user just did, and without it the
 * chip only springs back. It lasts until the next branch pick, as before; the other notes
 * return then.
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
  if (at.switchFailed) return 'switch-failed'
  if (!at.agent) return at.runner ? 'cant-run' : null
  return at.example ? 'example' : null
}
