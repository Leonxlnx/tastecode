/** The one note the chat box shows above its card, if any. */
export type ComposerNote =
  | 'cant-run'
  | 'not-in-build'
  | 'no-agent'
  | 'example'
  | 'switch-failed'
  | 'folder-gone'
  | 'no-pictures'
  | 'no-voice'
  | 'cant-ask'
  | null

/**
 * Which note wins when more than one applies: the box has room for one. Git's reason for a
 * refused branch switch comes first: it answers what the user just did, and without it the
 * chip only springs back. It lasts until the next branch pick, as before; the other notes
 * return then. That the agent takes no pictures, or its model hears no voice message, with one
 * in the box, and that it can't ask first come last: the chat can still be sent.
 * - `agent`: the model's agent is known and can send it.
 * - `runner`: the agents have named the agent that would run the model.
 * - `example`: the project is an example, with nothing on disk.
 * - `switchFailed`: git refused the branch this new chat's folder was asked to switch to.
 * - `gone`: the project's folder is gone (moved or deleted) as the server last looked: said
 *   before a send, in the words the server answers a send with, over every note but git's.
 * - `noPictures`: a picture is in the box and the model's agent takes none.
 * - `noVoice`: a voice message is in the box and the model doesn't hear it.
 * - `cantAsk`: the chat's access level promises a question the model's agent can't ask
 *   (`askLost`).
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
  noVoice?: boolean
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
  if (at.noVoice) return 'no-voice'
  return at.cantAsk ? 'cant-ask' : null
}

/**
 * Whether the access level promises a question that never comes: the chat box shows another one
 * than the Ask first you chose because the model's agent declares it can't ask (its modes leave
 * Ask first out), or it runs in Auto-approve, which asks before commands, on an agent that never
 * asks.
 * - `chosen`: the access level you chose (kept while the agent can't run it).
 * - `shown`: the one the chip shows and the chat runs in.
 * - `asks`: false for an agent that declares it can't ask in any mode (`AgentCan.ask`).
 */
export function askLost(chosen: string, shown: string, asks = true): boolean {
  if (shown === 'ask') return false
  return chosen === 'ask' || (shown === 'auto' && !asks)
}

/** What the server answers a send in a project whose folder is gone (orchestrator.ts
    goneFolderMessage), said before the send. */
export const goneFolderNote = (folder: string) =>
  `This chat’s folder ${folder} is gone (moved or deleted). Put it back, or start a new chat in another project.`

/** The same on New chat, where nothing was said yet: another project does. */
export const goneProjectNote = (folder: string) =>
  `This project’s folder ${folder} is gone (moved or deleted). Choose another project, or open a folder.`

/** Said when /fork has nothing it can copy (no finished turn, or one under way). New. */
export const CANT_FORK = 'This chat can’t be forked yet.'

/** Said in the box that /clear or /fork took the words to, of files that can't be read. */
export const leftOutNote = (names: readonly string[]) =>
  `${names.map((name) => `“${name}”`).join(', ')} can’t be read any more. Add ${names.length > 1 ? 'them' : 'it'} again.`

/** Said after a send that didn't go because attached files can't be read (outgoing.ts). */
export const unreadNote = (names: readonly string[]) =>
  `This message wasn’t sent: ${leftOutNote(names)}`

/** Said when Enter has waited for a kept draft's files and they still aren't in the box. New. */
export const FILES_LOADING =
  'This message’s files are still loading. Send again to send it without them.'

/** What was typed, short enough for a line. */
const said = (text: string) => `“${text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text}”`

/** Said when /model or /effort names something before any agent has said what it has. */
export const AGENTS_LOADING = 'The agents are still loading. Try again in a moment.'

/** Said when a model- or effort-dependent command runs before the chat's setup has loaded. */
export const CHAT_LOADING = 'This chat is still loading. Try again in a moment.'

/** Said when /parallel is sent with attached files or pictures it cannot forward. */
export const PARALLEL_NO_FILES =
  '/parallel can’t take attached files or pictures. Remove them, or mention project files with @.'

/** Said when /model names none of the models of `agent` (the one in use: another may have it),
    or words that several have. */
export const modelNote = (agent: string, typed: string, several: boolean) =>
  `${several ? `${said(typed)} fits more than one model.` : `${agent} has no model called ${said(typed)}.`} Type /model to see them all.`

/** Said when /effort names no level of the model in use, or none at all. */
export const effortNote = (model: string, typed: string, levels: readonly string[]) =>
  levels.length === 0
    ? `${model || 'This model'} has no effort levels.`
    : typed
      ? `${model || 'This model'} has no ${said(typed)} level. Its levels: ${levels.join(', ')}.`
      : `Type a level after /effort: ${levels.join(', ')}.`
