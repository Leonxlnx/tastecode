/**
 * Every word the engine puts in front of you: a chat's notices, what a tool row is called,
 * the "don't ask again" button. All here, so they can be read and changed in one place.
 *
 * Where TasteCode's classic client already says something for the same thing its words are
 * used (the file and what it's for is named at each); otherwise the desktop host's
 * (apps/desktop/src/host/chat). The few that neither had are marked "new".
 */
import type { ApprovalMode } from '../core/dev'

/** What a tool row is called. The host's words (host/chat/describe.ts). A tool with none of
    these names is called by its own, made readable ("list_issues" is "List issues"). */
export const TOOL = {
  run: 'Run',
  edit: 'Edit',
  write: 'Write',
  agent: 'Agent',
  read: 'Read',
  search: 'Search',
  fetch: 'Fetch',
  webSearch: 'Search the web',
  skill: 'Skill',
  findTools: 'Find tools',
  /** The agent asking you something (its question card follows). Sable's words. */
  question: 'Ask a question',
  /** The app's own Browser and computer tools, in what they do. New (they read "Browser open"
      and the like before, after the tool's id). */
  browserOpen: 'Open a page in the Browser',
  browserClick: 'Click in the Browser',
  browserType: 'Type in the Browser',
  browserScroll: 'Scroll in the Browser',
  browserRead: 'Read the page in the Browser',
  browserLook: 'Look at the page in the Browser',
  browserConsole: "Read the Browser's console",
  computerLook: 'Look at the screen',
  computerClick: 'Click on the computer',
  computerType: 'Type on the computer',
  computerKey: 'Press keys on the computer',
  computerScroll: 'Scroll on the computer',
  /** The app's own tools app_read and app_change (features/appctl). */
  appRead: 'Read the app',
  appChange: 'Changed a setting',
  plan: 'Plan',
  /** An automatic reviewer deciding on a risky step. Classic client: "Auto-review" (ui/approval-modes.ts). */
  review: 'Auto-review',
  /** Something the agent reported that has no row of its own. New. */
  event: 'Event',
} as const

/** What the line over the chat box says while a step runs, by the step's name: the verb in
    the designer's own demo words ("Reading src/sidebar.ts", "Editing src/sidebar.ts",
    "Running the typecheck", chat/demo.ts). A step with none of these names says its own name
    and what it's on. New. */
const DOING: Record<string, string> = {
  [TOOL.run]: 'Running',
  [TOOL.edit]: 'Editing',
  [TOOL.write]: 'Writing',
  [TOOL.read]: 'Reading',
  [TOOL.search]: 'Searching for',
  [TOOL.fetch]: 'Fetching',
  [TOOL.webSearch]: 'Searching the web for',
  [TOOL.skill]: 'Using the skill',
  [TOOL.agent]: 'Helper:',
}

/** The line's words for a running step: "Editing index.html", "Running npm test". A file
    is named by its last part; the line ends in an ellipsis when it runs long. */
export function doingOf(step: { tool: string; title: string; detail?: string }): string {
  const on =
    step.detail && (step.tool === 'edit' || step.tool === 'read')
      ? (step.detail.split(/[\\/]/).pop() ?? step.detail)
      : step.detail
  const verb = DOING[step.title] ?? step.title
  return on ? `${verb} ${on}` : verb
}

/** How risky the automatic reviewer found a step, over its reasons. New. */
export const risk = (level: string) => `Risk: ${level}`

/** A request for more access with no command or file to it. Classic client's ask
    (ui/Approval.tsx: "Grant extra access?"), as a row's name. */
export const EXTRA_ACCESS = 'Grant extra access'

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
export const newSession = (where: string) =>
  `New ${where} session: the saved one could not be reopened, so the chat so far was carried over`

/** A message the server didn't take, with what it said. New. */
export const notSent = (why: string) => `That message wasn't sent: ${why}`
/** The connection went while a message was on its way, and it isn't in the chat. New. */
export const MAYBE_NOT_SENT =
  "That message may not have been sent: the connection was lost. Send it again if it isn't here."
/** A chat whose messages couldn't be read from the server. New. */
export const notRead = (why: string) => `This chat couldn't be read: ${why}`
/** An answer to an ask or a question the server didn't take. New. */
export const notAnswered = (why: string) => `That answer didn't go through: ${why}`
/** A change of model, effort or permissions the server didn't take. New. */
export const notChanged = (why: string) => `That change didn't go through: ${why}`
/** Stop that didn't work (the turn runs in the agent's own app, say). The server's words follow. New. */
export const notStopped = (why: string) => `The turn wasn't stopped: ${why}`
/** A chat can't move to another agent while a turn runs. New. */
export const MOVE_LATER =
  'The chat stays on its agent while a turn is under way. Pick the other one again when it has ended.'
/** A chat can't move to another account while a turn runs. New. */
export const ACCOUNT_LATER =
  'The chat stays on its account while a turn is under way. Pick the other one again when it has ended.'
/** Sending an earlier message again in other words isn't there on the server yet. New. */
export const NO_EDIT = "Changing an earlier message isn't available yet."
/** What an answered question shows for an answer typed hidden (a password, a key). New. */
export const SECRET_ANSWER = '••••••'
/** An image the agent can't take. The host's words (host/chat/index.ts). */
export const IMAGE_NOT_ATTACHED = '(not attached: this agent takes no images here)'
/** A pasted file too big to send as text. The host's words. */
export const FILE_NOT_ATTACHED = "it couldn't be attached"
/** A new chat's name until it has one. The interface's own (chat/store.ts). */
export const NEW_CHAT = 'New chat'
/** When the server gave no reason. New. */
export const NO_REASON = 'the server gave no reason'
