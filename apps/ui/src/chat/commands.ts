/**
 * Slash commands: Claude Code's, as it lists them for a folder (store.ts: useCommands), and
 * a few of Yolren's own, which do what Claude Code's would do in its terminal but here: a
 * new chat, a fork, the chat's name, model and effort. Claude Code's that only make sense in
 * its own terminal (pickers, colours, its settings screen) aren't offered.
 */
import type { ChatCommand } from '@yolren/contracts'

/** Yolren's own, done in the window instead of being sent. `chat`: only in a chat. */
export const OWN: (ChatCommand & { chat?: boolean })[] = [
  { name: 'clear', description: 'Start a new chat in this tab', own: true },
  { name: 'fork', description: 'Fork this chat into a new tab', own: true, chat: true },
  { name: 'rename', description: 'Rename this chat', hint: '<name>', own: true, chat: true },
  { name: 'model', description: 'Switch the model', hint: '<model>', own: true },
  { name: 'effort', description: 'Set how hard it thinks', hint: '<level>', own: true },
  {
    name: 'status',
    description: 'Show the account this chat runs on, its limits and the setup',
    own: true,
  },
  {
    name: 'goal',
    description: 'Pin a goal over the chat and tell the agent once',
    hint: '<goal> | clear',
    own: true,
  },
]

/** What the chat box knows about where it runs, for the commands it offers: whether its chat
    can be forked, and the names of the models and levels of effort of the agent in use (the
    hints of /model and /effort). Absent: as before (fork offered, generic hints). */
export type CommandContext = {
  fork?: boolean
  models?: readonly string[]
  efforts?: readonly string[]
}

/** How many model names /model's hint names before it stops. */
const HINT_MODELS = 4

/** Yolren's own for this chat box: /fork only where the chat can be forked, /effort only for
    a model with levels to choose between, hints from the agent in use. */
function ownFor(inChat: boolean, context: CommandContext = {}) {
  const { models, efforts } = context
  return OWN.filter(
    (command) =>
      (inChat || !command.chat) &&
      !(command.name === 'fork' && context.fork === false) &&
      !(command.name === 'effort' && efforts !== undefined && efforts.length < 2),
  ).map((command) => {
    if (command.name === 'model' && models?.length)
      return {
        ...command,
        hint:
          models.slice(0, HINT_MODELS).join(' | ') + (models.length > HINT_MODELS ? ' | …' : ''),
      }
    if (command.name === 'effort' && efforts && efforts.length > 1)
      return { ...command, hint: `${efforts[0]} … ${efforts[efforts.length - 1]}` }
    return command
  })
}

/** Other names for Yolren's own, as Claude Code and other apps call them. */
const ALIASES: Record<string, string> = { new: 'clear', reset: 'clear' }

/** Claude Code's that are its terminal's own screens, or Yolren's own above. */
const HIDDEN = new Set([
  'clear',
  'status',
  'goal',
  'rename',
  'model',
  'effort',
  'config',
  'color',
  'focus',
  'heapdump',
  'mcp',
  'agents',
  'output-style',
  'fast',
  'design-consent',
  'design-revoke',
  'workflow-launch-exec',
  'reload-plugins',
  'reload-skills',
  'login',
  'logout',
  'permissions',
  'hooks',
  'resume',
  'ide',
  'terminal-setup',
  'vim',
  'theme',
  'exit',
  'quit',
  'statusline',
  'plugin',
  'plugins',
  'install-github-app',
  'install-slack-app',
  'privacy-settings',
  'upgrade',
  'doctor',
  'add-dir',
  'export',
  'rewind',
  'tasks',
  'bashes',
  'todos',
])

/** Yolren's own that also work mid-message, after other words. */
const MID = new Set(['status', 'model', 'effort', 'rename'])

export const midCommands = (inChat: boolean, context?: CommandContext) =>
  ownFor(inChat, context).filter((command) => MID.has(command.name))

/** Every command the box offers: Yolren's, then the folder's and yours, then Claude
    Code's built-in ones and skills. */
export function commandsFor(
  theirs: ChatCommand[],
  inChat: boolean,
  context?: CommandContext,
): ChatCommand[] {
  const own = ownFor(inChat, context)
  const rest = theirs.filter(
    (command) => !HIDDEN.has(command.name) && !command.name.startsWith('_'),
  )
  return [
    ...own,
    ...rest.filter((command) => command.own),
    ...rest.filter((command) => !command.own),
  ]
}

/** A message that is one of Yolren's own commands: its name and what follows. */
export function ownCommand(text: string, inChat: boolean, context?: CommandContext) {
  const found = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!found) return null
  const name = ALIASES[found[1]!] ?? found[1]
  const command = ownFor(inChat, context).find((one) => one.name === name)
  return command ? { name: command.name, rest: (found[2] ?? '').trim() } : null
}
