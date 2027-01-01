/**
 * Every word the engine puts in front of you: a chat's notices, what a tool row is called,
 * the "don't ask again" button. All here, so they can be read and changed in one place.
 *
 * Where TasteCode's classic client already says something for the same thing its words are
 * used (the file and what it's for is named at each); otherwise the desktop host's
 * (apps/desktop/src/host/chat). The few that neither had are marked "new".
 */
import { shownCommand } from '../../chat/command-words'
import { gistOf } from '../../chat/step-gist'
import { DETAIL_SHORT, firstWords, shortDetail, verbAndObject } from '../../chat/step-text'
import { PRODUCT_NAME } from '../../product'
import type { ApprovalMode } from '../core/dev'

/** What a tool row is called. The host's words (host/chat/describe.ts). A tool with none of
    these names is called by its own, made readable ("list_issues" is "List issues"). */
export const TOOL = {
  run: 'Run',
  edit: 'Edit',
  write: 'Write',
  agent: 'Subagent',
  /** Subagents a script starts and gathers, as one step. */
  workflow: 'Workflow',
  startThread: 'Start a new chat',
  read: 'Read',
  search: 'Search',
  fetch: 'Fetch',
  webSearch: 'Search the web',
  skill: 'Skill',
  findTools: 'Find tools',
  /** Claude Code's own plan file, written in plan mode to its account folder (not to your
      project): the adapter sends it as the call `plan_file`. New. */
  planFile: 'Write the plan',
  /** Claude Code's task list (TodoWrite); the list itself shows over the chat box. New. */
  todos: 'Update the task list',
  /** The agent asking you something (its question card follows). Sable's words. */
  question: 'Ask a question',
  /** What agents do beside their steps, by the many names they have for it (known-tools.ts). A
      look at a command under way, words typed into it, and its end. New. */
  waitCommand: 'Wait for a running command',
  typeCommand: 'Type into a running command',
  stopCommand: 'Stop a running command',
  checkWork: 'Check on work in the background',
  stopWork: 'Stop work in the background',
  pause: 'Wait a moment',
  /** A step whose agent gave it no name. New. */
  some: 'Use a tool',
  /** A script the agent wrote to call its tools. New. */
  script: 'Run a script',
  list: 'List files',
  picture: 'Look at a picture',
  makePicture: 'Make a picture',
  tellAgent: 'Write to a subagent',
  waitAgents: 'Wait for subagents',
  stopAgent: 'Stop a subagent',
  hook: 'Read a hook’s message',
  reviewStarts: 'Start a review',
  reviewEnds: 'Finish the review',
  /** The app's own Browser and computer tools, in what they do. New (they read "Browser open"
      and the like before, after the tool's id). */
  browserOpen: 'Open a page in the Browser',
  browserClick: 'Click in the Browser',
  browserType: 'Type in the Browser',
  browserScroll: 'Scroll in the Browser',
  browserRead: 'Read the page in the Browser',
  browserLook: 'Look at the page in the Browser',
  browserConsole: 'Read the Browser’s console',
  computerLook: 'Look at the screen',
  computerClick: 'Click on the computer',
  computerType: 'Type on the computer',
  computerKey: 'Press keys on the computer',
  computerScroll: 'Scroll on the computer',
  /** The app's own tools app_read and app_change (features/appctl). */
  appRead: 'Read the app',
  appChange: 'Changed a setting',
  /** The app's own tools theme_list, theme_read, theme_write and theme_use. New. */
  themeRead: 'Read the themes',
  themeWrite: 'Wrote a theme',
  themeUse: 'Changed the theme',
  /** The app's own tool `remember` (Settings, Memory): only what the line in the chat does not
      say already is a step. New. */
  remember: 'Remember',
  rememberedBefore: 'Already remembered',
  notRemembered: 'Not remembered',
  /** The agent calls you: the app's own ping_user, or a tool of the agent's that does the same. New. */
  ping: 'Send you a ping',
  plan: 'Plan',
  /** An automatic reviewer deciding on a risky step. Classic client: "Auto-review" (ui/approval-modes.ts). */
  review: 'Auto-review',
  /** Something the agent reported that has no row of its own. New. */
  event: 'Event',
} as const

/** Why `remember` kept nothing, for you: the server's answer is written for the agent
    (apps/server/src/memory-tools.ts). What it refuses for everybody is ready as it is. New. */
const NOT_KEPT: [RegExp, string][] = [
  [/the person writes to/i, 'Only an agent you write to can keep something.'],
  [/switched memory off/i, 'Memory is off.'],
  [/one word says too little/i, 'One word says too little later.'],
  [/only what the person typed/i, 'Only your own words are kept.'],
  [/belongs to no project/i, 'This chat belongs to no project.'],
]
export const notKeptWords = (said: string): string =>
  NOT_KEPT.find(([about]) => about.test(said))?.[1] ?? said.replace(/\s*Tell the person\.$/, '')

/** What `app_change` names a setting whose key says nothing to a person. */
export const HOME_WORDS = 'Words over New chat'

/** What the line over the chat box says while a step runs, by the step's name: the verb in
    the designer's own demo words ("Reading src/sidebar.ts", "Editing src/sidebar.ts",
    "Running the typecheck", chat/demo.ts), followed by what it's on. New. */
const DOING: Record<string, string | ((on: string) => string)> = {
  [TOOL.run]: 'Running',
  [TOOL.edit]: 'Editing',
  [TOOL.write]: 'Writing',
  [TOOL.read]: 'Reading',
  [TOOL.search]: 'Searching for',
  [TOOL.fetch]: 'Fetching',
  [TOOL.webSearch]: 'Searching the web for',
  [TOOL.skill]: 'Using the skill',
  [TOOL.agent]: 'Subagent:',
  [TOOL.workflow]: 'Workflow:',
  [TOOL.ping]: 'Pinging you:',
  [TOOL.remember]: 'Remembering:',
  [TOOL.startThread]: (on) => `Starting a new chat · ${on}`,
  [TOOL.browserOpen]: (on) => `Opening ${on} in the Browser`,
  [TOOL.browserClick]: (on) => `Clicking ${on} in the Browser`,
  [TOOL.browserType]: (on) => `Typing into ${on} in the Browser`,
  [TOOL.browserRead]: (on) => `Reading ${on} in the Browser`,
  [TOOL.computerClick]: (on) => `Clicking at ${on} on the computer`,
  [TOOL.computerKey]: (on) => `Pressing ${on} on the computer`,
  [TOOL.computerScroll]: (on) => `Scrolling at ${on} on the computer`,
  [TOOL.appChange]: (on) => `Changing a setting: ${on}`,
  [TOOL.plan]: () => 'Writing the plan',
  [TOOL.planFile]: () => 'Writing the plan',
  [TOOL.todos]: () => 'Updating the task list',
  [TOOL.findTools]: (on) => `Finding tools · ${on}`,
  [TOOL.typeCommand]: (on) => `Typing ${on} into a running command`,
  [TOOL.list]: 'Listing files in',
  [TOOL.picture]: 'Looking at',
  [TOOL.makePicture]: (on) => `Making a picture · ${on}`,
  [TOOL.tellAgent]: (on) => `Writing to a subagent · ${on}`,
}

/** A step with nothing it's on: what it does, in plain words, never a bare verb. A streamed
    call names its file or command a moment after it starts, so the first few are its words
    until then. New. */
const UNNAMED: Record<string, { row?: string; doing: string }> = {
  [TOOL.run]: { row: 'Run a command', doing: 'Running a command' },
  [TOOL.edit]: { row: 'Edit a file', doing: 'Editing a file' },
  [TOOL.write]: { row: 'Write a file', doing: 'Writing a file' },
  [TOOL.read]: { row: 'Read a file', doing: 'Reading a file' },
  [TOOL.search]: { row: 'Search', doing: 'Searching' },
  [TOOL.fetch]: { row: 'Fetch a page', doing: 'Fetching a page' },
  [TOOL.webSearch]: { row: 'Search the web', doing: 'Searching the web' },
  [TOOL.skill]: { row: 'Use a skill', doing: 'Using a skill' },
  [TOOL.agent]: { row: 'Start a subagent', doing: 'Starting a subagent' },
  [TOOL.workflow]: { row: 'Start a workflow', doing: 'Starting a workflow' },
  [TOOL.startThread]: { doing: 'Starting a new chat' },
  [TOOL.question]: { doing: 'Asking you a question' },
  [TOOL.plan]: { doing: 'Writing the plan' },
  [TOOL.planFile]: { doing: 'Writing the plan' },
  [TOOL.todos]: { doing: 'Updating the task list' },
  [TOOL.findTools]: { doing: 'Finding tools' },
  [TOOL.waitCommand]: { doing: 'Waiting for a running command' },
  [TOOL.typeCommand]: { doing: 'Typing into a running command' },
  [TOOL.stopCommand]: { doing: 'Stopping a running command' },
  [TOOL.checkWork]: { doing: 'Checking on work in the background' },
  [TOOL.stopWork]: { doing: 'Stopping work in the background' },
  [TOOL.pause]: { doing: 'Waiting a moment' },
  [TOOL.script]: { doing: 'Running a script' },
  [TOOL.some]: { doing: 'Using a tool' },
  [TOOL.list]: { doing: 'Listing files' },
  [TOOL.picture]: { doing: 'Looking at a picture' },
  [TOOL.makePicture]: { doing: 'Making a picture' },
  [TOOL.tellAgent]: { doing: 'Writing to a subagent' },
  [TOOL.waitAgents]: { doing: 'Waiting for subagents' },
  [TOOL.stopAgent]: { doing: 'Stopping a subagent' },
  [TOOL.browserOpen]: { doing: 'Opening a page in the Browser' },
  [TOOL.browserClick]: { doing: 'Clicking in the Browser' },
  [TOOL.browserType]: { doing: 'Typing in the Browser' },
  [TOOL.browserScroll]: { doing: 'Scrolling in the Browser' },
  [TOOL.browserRead]: { doing: 'Reading the page in the Browser' },
  [TOOL.browserLook]: { doing: 'Looking at the page in the Browser' },
  [TOOL.browserConsole]: { doing: 'Reading the Browser’s console' },
  [TOOL.computerLook]: { doing: 'Looking at the screen' },
  [TOOL.computerClick]: { doing: 'Clicking on the computer' },
  [TOOL.computerType]: { doing: 'Typing on the computer' },
  [TOOL.computerKey]: { doing: 'Pressing keys on the computer' },
  [TOOL.computerScroll]: { doing: 'Scrolling on the computer' },
  [TOOL.appRead]: { doing: 'Reading the app' },
  [TOOL.remember]: { doing: 'Remembering' },
  [TOOL.appChange]: { doing: 'Changing a setting' },
}

/** A row's name as shown: "Run a command" for a Run whose command hasn't come yet. */
export const rowTitle = (step: { title: string; detail?: string }): string =>
  step.detail ? step.title : (UNNAMED[step.title]?.row ?? step.title)

/** The line's words for a running step: "Editing index.html", "Running npm test". What
    follows the verb is what the step's row shows after its own (chat/step-text.ts): a file by its
    name, a command by its first words cut at a word (without the folder it goes to first), a
    search by its start; the whole of it stays inside the opened row. Any other tool (an MCP server's, another agent's)
    reads as its row does: "List issues · github". */
export function doingOf(
  step: {
    tool: string
    title: string
    detail?: string
    full?: string
    about?: string
    file?: unknown
  },
  cwd = '',
): string {
  // The agent's own words for a command say more than any part of it.
  if (step.tool === 'run' && step.about) return step.about
  if (!step.detail) {
    // A title that carries its object ("Web search: tide tables") is cut as the row cuts it.
    const { verb, object } = verbAndObject(step.title)
    if (!object) return UNNAMED[step.title]?.doing ?? verb
    return `${verb} · ${shortDetail(step.tool, object)}`
  }
  const pathy = step.tool === 'read' || (step.tool === 'edit' && Boolean(step.file))
  let detail = step.detail
  if (step.tool === 'run') {
    const gist = gistOf(whatRuns(detail, step.full, cwd))
    if (gist.does !== 'run') return LOOKING[gist.does](firstWords(gist.object, DETAIL_SHORT))
    detail = gist.object
  }
  const on = shortDetail(step.tool, detail, pathy ? detail : undefined)
  const verb = DOING[step.title]
  if (typeof verb === 'function') return verb(on)
  return verb ? `${verb} ${on}` : `${step.title} · ${on}`
}

/** A command that only looks, by what it looks at (chat/step-gist.ts): the words of the tools that
    other agents have for the same. */
const LOOKING = {
  read: (on: string) => `Reading ${on}`,
  search: (on: string) => `Searching for ${on}`,
  list: (on: string) => `Listing files ${on}`.trim(),
}

/** A command without going to another folder first ("cd <folder>; npm test"): the folder took all
    the room of the line, and what runs was cut off. The step's row still says both. */
function whatRuns(detail: string, full: string | undefined, cwd: string): string {
  // The folder can stand on a line of its own, with what runs under it.
  const [all, more] = full && detail.endsWith(' …') ? [full, ' …'] : [detail, '']
  const [line = '', ...rest] = shownCommand(all, cwd, true).split('\n')
  return line.trim() + (rest.length > 0 ? more : '')
}

/** Several helpers at work at once: how many, not the newest one's name. New. */
export const runningHelpers = (count: number) => `Running ${count} subagents`

/** How risky the automatic reviewer found a step, over its reasons. New. */
export const risk = (level: string) => `Risk: ${level}`

/** A request for more access with no command or file to it. Classic client's ask
    (ui/Approval.tsx: "Grant extra access?"), as a row's name. */
export const EXTRA_ACCESS = 'Grant extra access'

/** Under a tool's input that did not come whole, on an ask: "… and more" (a step's cut output,
    items.tsx) alone would read as shown elsewhere. New. */
export const INPUT_CUT = '… and more that isn’t shown'

/** The "don't ask again" button on an ask. Classic client (ui/Approval.tsx). */
export const ALWAYS = 'Always this session'
/** The yes on a card about a step of the app's Browser whose yes the server extends to the
    turn's further looking steps on that site (the server's browser-turn-grant.ts). New. */
export const ALLOW_TURN = 'Allow this turn'
/** The server's mark for that site, on the ask's very last line (BROWSER_TURN_SITE). Read only
    on an ask about one of the app's own Browser tools: any other text (a provider's title, an
    MCP server's description) can't relabel a card, and the mark counts only as the last line. */
const TURN_SITE = '@turn-site '
const BROWSER_ASK =
  /^(?:mcp__tastecode__|tastecode[._])browser_(?:open|navigate|click|type|scroll|read_text|screenshot|console)$/
export function turnSiteOf(reason: string | undefined): string | undefined {
  const lines = (reason ?? '').split('\n')
  if (lines.length < 2 || !BROWSER_ASK.test(lines[0]!.trim())) return undefined
  const last = lines[lines.length - 1]!
  return last.startsWith(TURN_SITE) ? last.slice(TURN_SITE.length).trim() || undefined : undefined
}
/** The rows whose waiting card a yes extends to the turn: only those say "Allow this turn". */
export const turnScoped = new Set<string>()

/** A waiting ask the app allowed because the chat moved to a mode that wouldn't have asked,
    named as the mode menu names it (places.ts). New; the words are the owner's call (report
    w19-modes). A server that doesn't say which mode: the plain form. */
const MODE_NAMES: Record<ApprovalMode, string> = {
  ask: 'Ask first',
  auto: 'Auto-approve',
  'auto-review': 'Auto-review',
  full: 'Full access',
}
export const allowedBy = (mode: ApprovalMode | undefined) =>
  mode ? `Allowed by ${MODE_NAMES[mode]}` : 'Allowed by the chosen mode'

/** A chat moved to another provider, agent or model. Classic client (ui/Thread.tsx,
    providerNoticeLabel). `where`: the names, joined with " · ". */
export const switchedTo = (where: string) => `Switched to ${where}`
/** While the move runs (the new agent starts), and while it waits for the turn under way.
    New; the words are the owner's call (report w21-handoff). */
export const switchingTo = (where: string, afterTurn: boolean) =>
  afterTurn ? `Switching to ${where} after this turn` : `Switching to ${where}…`
/** The chat goes on with another account of its agent; the window adds which one. New. */
export const SWITCHED_ACCOUNT = 'Switched account'
export const newSession = (where: string) =>
  `New ${where} session: the saved one could not be reopened, so the chat so far was carried over`

/** What the chat's line says while its agent's program is not up yet. New. */
export const startingUp = (agent: string) => `Starting ${agent}`

/** The same line while the connection is down: the message goes by itself once it is back. New. */
export const WAITS_FOR_LINE = 'Waiting for the connection'
/** Why what waited for the connection is back in its box: it did not come back in time. New. */
export const NO_LINE = `${PRODUCT_NAME} isn’t connected to its server.`

/** A Stop before the agent was up for the message, as the server says it. */
export const STOPPED_AT_START = 'turn cancelled while resuming'
/** A message the server didn't take, with what it said. New. */
export const notSent = (why: string) =>
  `That message wasn’t sent: ${why === STOPPED_AT_START ? 'the chat was stopped while its agent was starting.' : why}`
/** Why a message with a picture over the server's limit isn't sent (`notSent`). New. */
export const tooBig = (name: string) => `the picture “${name}” is larger than 25 MB`
/** The connection went while a message was on its way, and it isn't in the chat. New. */
export const MAYBE_NOT_SENT =
  'That message may not have been sent: the connection was lost. Send it again if it isn’t here.'
/** A chat whose messages couldn't be read from the server. New. */
/** The row that says so. */
export const NOT_READ = 'note:load'
/** The row that says why a new chat was not started. */
export const FAILED_START = 'note:failed-start'
export const notRead = (why: string) => `This chat couldn’t be read: ${why}`
/** An answer to an ask or a question the server didn't take. New. */
export const notAnswered = (why: string) => `That answer didn’t go through: ${why}`
/** A change of model, effort or permissions the server didn't take. New. */
export const notChanged = (why: string) => `That change didn’t go through: ${why}`
/** Stop that didn't work (the turn runs in the agent's own app, say). The server's words follow. New. */
export const notStopped = (why: string) => `The turn wasn’t stopped: ${why}`
/** A chat on an agent can't move to an API connection (the server has no way to). New. */
export const NO_MOVE_TO_CONNECTION =
  'a chat can’t move to an API connection. Start a new chat to use it.'
/** Sending an earlier message again in other words isn't there on the server yet. New. */
export const NO_EDIT = 'Changing an earlier message isn’t available yet.'
/** What an answered question shows for an answer typed hidden (a password, a key). New. */
export const SECRET_ANSWER = '••••••'
/** An image the agent can't take. The host's words (host/chat/index.ts). */
export const IMAGE_NOT_ATTACHED = '(not attached: this agent takes no images here)'
/** A pasted file too big to send as text. The host's words. */
export const FILE_NOT_ATTACHED = 'it couldn’t be attached'
/** A new chat's name until it has one. The interface's own (chat/store.ts). */
export const NEW_CHAT = 'New chat'
/** When the server gave no reason. New. */
export const NO_REASON = 'the server gave no reason'
