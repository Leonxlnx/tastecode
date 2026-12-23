/** The one note the chat box shows above its card, if any. */
export type ComposerNote =
  | 'cant-run'
  | 'not-in-build'
  | 'no-agent'
  | 'example'
  | 'switch-failed'
  | 'folder-gone'
  | 'no-pictures'
  | 'cant-ask'
  | null

/**
 * Which note wins when more than one applies: the box has room for one. Git's reason for a
 * refused branch switch comes first: it answers what the user just did, and without it the
 * chip only springs back. It lasts until the next branch pick, as before; the other notes
 * return then. That the agent takes no pictures, with one in the box, and that it can't ask
 * first come last: the chat can still be sent.
 * - `agent`: the model's agent is known and can send it.
 * - `runner`: the agents have named the agent that would run the model.
 * - `example`: the project is an example, with nothing on disk.
 * - `switchFailed`: git refused the branch this new chat's folder was asked to switch to.
 * - `gone`: the project's folder is gone (moved or deleted) as the server last looked: said
 *   before a send, in the words the server answers a send with, over every note but git's.
 * - `noPictures`: a picture is in the box and the model's agent takes none.
 * - `cantAsk`: Ask first is chosen but the model's agent can't run it (`askLost`).
 * - `notInBuild`: the model's agent is one this build doesn't offer (a chat from an older
 *   profile): no model picked would make that agent run, so it says so instead.
 * - `noAgent`: the full roster is in and no agent can take a chat (none that can run lists a
 *   model: `usable`). Said only when
 *   no agent is named for the model: a named one says what keeps it from running.
 */
export function composerNote(at: {
  agent: boolean
  runner: boolean
  example: boolean
  switchFailed: boolean
  noPictures?: boolean
  cantAsk?: boolean
  noAgent?: boolean
  notInBuild?: boolean
  gone?: boolean
}): ComposerNote {
  if (at.switchFailed) return 'switch-failed'
  if (at.gone) return 'folder-gone'
  if (!at.agent)
    return at.runner ? 'cant-run' : at.notInBuild ? 'not-in-build' : at.noAgent ? 'no-agent' : null
  if (at.example) return 'example'
  if (at.noPictures) return 'no-pictures'
  return at.cantAsk ? 'cant-ask' : null
}

/**
 * Whether the chat box shows another access level than the Ask first you chose because the
 * model's agent declares it can't ask (its modes leave Ask first out). A plan turn shows Plan
 * in the chip instead and changes nothing, so it says nothing then.
 * - `chosen`: the access level you chose (kept while the agent can't run it).
 * - `shown`: the one the chip shows and the chat runs in.
 */
export function askLost(chosen: string, shown: string, plan: boolean): boolean {
  return chosen === 'ask' && shown !== 'ask' && !plan
}

/** What the server answers a send in a project whose folder is gone (orchestrator.ts
    goneFolderMessage), said before the send. */
export const goneFolderNote = (folder: string) =>
  `This chat's folder ${folder} is gone (moved or deleted). Put it back, or start a new chat in another project.`

/** Said when /fork has nothing it can copy (no finished turn, or one under way). New. */
export const CANT_FORK = 'This chat can’t be forked yet.'
/** Said when /model names a model the agent in use doesn't have. New. */
export const noModel = (name: string) => `No model here is called “${name}”.`
/** Said when /effort names no level the model has, or none at all. New. */
export const noLevel = (levels: readonly string[]) =>
  `Pick one of these levels: ${levels.join(', ')}.`
/** Said when a file of the message was moved or deleted before it was sent. New. */
export const notReadable = (names: readonly string[]) =>
  `That message wasn’t sent: ${names.map((name) => `“${name}”`).join(', ')} can’t be read any more.`
