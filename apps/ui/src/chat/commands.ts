import type { ChatCommand } from '@yolren/contracts'
import { PRODUCT_NAME } from '../product'

export const OWN: (ChatCommand & { chat?: boolean; aliases?: readonly string[] })[] = [
  {
    name: 'clear',
    description: 'Start a new chat in this tab',
    own: true,
    aliases: ['new', 'reset'],
  },
  { name: 'fork', description: 'Fork this chat into a new tab', own: true, chat: true },
  { name: 'rename', description: 'Rename this chat', hint: '<name>', own: true, chat: true },
  { name: 'model', description: 'Switch the model', hint: '<model>', own: true },
  { name: 'effort', description: 'Set how hard it thinks', hint: '<level>', own: true },
  { name: 'feedback', description: `Send feedback to the ${PRODUCT_NAME} team`, own: true },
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
  {
    name: 'until',
    description: 'Work until a command passes, 5 rounds at most',
    hint: '<command> | stop',
    own: true,
    chat: true,
  },
  // Only while the server has parallel runs on (features/parallel); a trial without a surface.
  {
    name: 'parallel',
    description: 'Run one prompt several times, each in its own checkout',
    hint: '<runs> <prompt>',
    own: true,
  },
]

/** What the chat box knows about where it runs, for the commands it offers: whether its chat
    can be forked, and the names of the models and levels of effort of the agent in use (the
    hints of /model and /effort). Absent: as before (fork offered, generic hints). */
export type CommandContext = {
  fork?: boolean
  feedback?: boolean
  /** The server runs groups of runs (TASTECODE_PARALLEL_RUNS=1); /parallel exists only then. */
  parallel?: boolean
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
      !(command.name === 'feedback' && context.feedback !== true) &&
      !(command.name === 'parallel' && context.parallel !== true) &&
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

const ALIASES: Record<string, string> = { new: 'clear', reset: 'clear' }

const HIDDEN = new Set([
  'clear',
  'plan',
  'status',
  'goal',
  'rename',
  'model',
  'effort',
  'feedback',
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

export const midCommands = (
  inChat: boolean,
  context?: CommandContext,
  saved: readonly ChatCommand[] = [],
): ChatCommand[] => [
  ...ownFor(inChat, context).filter((command) => MID.has(command.name)),
  ...saved,
]

/** Every command the box offers: Yolren's, your saved prompts, then the folder's and yours,
    then Claude Code's built-in ones and skills. */
export function commandsFor(
  theirs: ChatCommand[],
  inChat: boolean,
  context?: CommandContext,
  saved: readonly ChatCommand[] = [],
): ChatCommand[] {
  const own = ownFor(inChat, context)
  const rest = theirs.filter(
    (command) => !HIDDEN.has(command.name) && !command.name.startsWith('_'),
  )
  // One name is one command: what runs is the app's own first, then yours over the agent's.
  const names = new Set(own.map((command) => command.name))
  const once = (command: ChatCommand) =>
    !names.has(command.name) && Boolean(names.add(command.name))
  return [
    ...own,
    ...saved,
    ...rest.filter((command) => command.own).filter(once),
    ...rest.filter((command) => !command.own).filter(once),
  ]
}

export function ownCommand(text: string, inChat: boolean, context?: CommandContext) {
  const found = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!found) return null
  const name = ALIASES[found[1]!] ?? found[1]
  const command = ownFor(inChat, context).find((one) => one.name === name)
  return command ? { name: command.name, rest: (found[2] ?? '').trim() } : null
}
