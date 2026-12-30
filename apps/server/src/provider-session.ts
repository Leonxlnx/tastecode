import { PRODUCT_NAME, type DomainEvent, type Thread } from '@harness/contracts'
import type { AgentSession } from './adapters.js'
import { inEveryProductName } from './earlier-product-names.js'
import { sliceCodeUnits } from './slice-code-units.js'

const MAX_LOST_TASK_NAMES = 10
const MAX_LOST_TASK_NAME_LENGTH = 120
const LOST_TASKS_START = 'The previous agent process ended while running '
const LOST_TASKS_END =
  ' in the background. No completion report will arrive. Check their status and restart any that still need to run.'

export function lostTasksNotice(tasks: readonly string[]): string {
  if (!tasks.length) return ''
  const names = tasks
    .slice(0, MAX_LOST_TASK_NAMES)
    .map((task) =>
      JSON.stringify(
        task.length > MAX_LOST_TASK_NAME_LENGTH
          ? `${sliceCodeUnits(task, MAX_LOST_TASK_NAME_LENGTH - 1)}…`
          : task,
      ),
    )
  const omitted = tasks.length - names.length
  const rest = omitted ? ` and ${omitted} more` : ''
  return `${LOST_TASKS_START}${names.join(', ')}${rest}${LOST_TASKS_END}\n\n`
}

/** Native history holds the agent-facing prompt. Only unwrap the complete generated paragraph. */
export function withoutLostTasksNotice(text: string): string {
  if (!text.startsWith(LOST_TASKS_START + '"')) return text
  const end = text.indexOf('\n\n')
  if (end < 0 || !text.endsWith(LOST_TASKS_END, end)) return text
  const labels = text.slice(LOST_TASKS_START.length, end - LOST_TASKS_END.length)
  return /"(?: and [1-9]\d* more)?$/.test(labels) ? text.slice(end + 2) : text
}

/**
 * What a chat's agent is told when the chat goes on by itself after a crash or an update, so
 * it names neither. Never change it: saved sessions hold it, and provider history knows the prompt
 * by it.
 */
export const GO_ON_PROMPT =
  'The app closed and opened again, which started this turn; the user wrote nothing new. Continue where you left off. When nothing is left to do, say so briefly.'

/** The line the chat shows for that turn: nobody typed it. */
export const WENT_ON_LINE = 'Went on after the app restarted'

/**
 * The line of an imported chat in place of the prompt that subagents started as they finished.
 * Never change it: an earlier version that opens the database writes a line it words otherwise
 * anew, and the end of its turn with it. The window says it as people read it now (`mirror.ts`).
 */
export const SUBAGENTS_FINISHED_LINE = 'Sub-agents finished'

/** What that line said for a day. Chats imported then keep it (`Store.mergeProviderHistory`). */
export const SUBAGENTS_FINISHED_LINE_ONCE = 'Subagents finished'

/** Whether a stored prompt is GO_ON_PROMPT, whatever notes went in front of it. */
export const isGoOnPrompt = (text: string): boolean => text.trimEnd().endsWith(GO_ON_PROMPT)

const restoreContextNotice = (name: string) =>
  `${name} restored the conversation and workspace to a saved checkpoint (or undid a restore). Your provider memory may still include turns that are no longer part of this conversation. Treat those later turns as superseded, inspect the current files, and follow the request below rather than continuing removed work.\n\n`

export const RESTORE_CONTEXT_NOTICE = restoreContextNotice(PRODUCT_NAME)

/** RESTORE_CONTEXT_NOTICE as every product name wrote it: stored prompts hold each. */
export const RESTORE_CONTEXT_NOTICES = inEveryProductName(restoreContextNotice)

const continueContextNotice = (name: string) =>
  `${name} started this chat to carry on an earlier conversation, for example one that stopped at a plan limit on another account. `

/**
 * Opens the first prompt of a chat that carries on an earlier one. The earlier
 * conversation follows, then CONTINUE_CONTEXT_REQUEST and the user's own words.
 */
export const CONTINUE_CONTEXT_NOTICE = continueContextNotice(PRODUCT_NAME)

const handoverContextNotice = (name: string) =>
  `${name} moved this conversation to you from another agent. `

/**
 * Opens the first prompt a chat sends after it moved to another provider.
 * The conversation so far follows, then CONTINUE_CONTEXT_REQUEST and the
 * user's own words.
 */
export const HANDOVER_CONTEXT_NOTICE = handoverContextNotice(PRODUCT_NAME)

/**
 * CONTINUE_CONTEXT_NOTICE and HANDOVER_CONTEXT_NOTICE as every product name wrote them:
 * stored prompts hold each.
 */
export const CONTEXT_NOTICES = [
  ...inEveryProductName(continueContextNotice),
  ...inEveryProductName(handoverContextNotice),
]

/** Ends the earlier conversation in a continued chat's first prompt; the user's request follows. */
export const CONTINUE_CONTEXT_REQUEST = '\n</earlier_conversation>\n\nUser request:\n'

/** The first sentence of DESIGN_FOLLOW_UP_NOTICE. */
const designFollowUpStart = (name: string) =>
  `This is an ordinary user turn, not an active ${name} Design phase. `

const designFollowUpNotice = (name: string) =>
  `${designFollowUpStart(name)}Earlier phase-only JSON protocols no longer apply. Follow the current request normally and explain your work in normal prose, unless the user explicitly requests structured data. If asked to launch a preview, perform the launch on an available local port and report its URL instead of returning a preview-plan JSON object.\n\nUser request:\n`

/**
 * Goes in front of an ordinary prompt in a chat that has a Design brief, so the agent
 * leaves the phase protocols behind; the user's words follow. Provider history
 * recognises it by its whole text, in every product name's wording
 * (DESIGN_FOLLOW_UP_NOTICES), so nothing but the name in it may change.
 */
export const DESIGN_FOLLOW_UP_NOTICE = designFollowUpNotice(PRODUCT_NAME)

/** DESIGN_FOLLOW_UP_NOTICE as every product name wrote it: stored prompts hold each. */
export const DESIGN_FOLLOW_UP_NOTICES = inEveryProductName(designFollowUpNotice)

/** The first sentence of each of DESIGN_FOLLOW_UP_NOTICES. */
export const DESIGN_FOLLOW_UP_STARTS = inEveryProductName(designFollowUpStart)

/**
 * The first sentence of every Design phase prompt, in every version so far. Provider history
 * recognises phase prompts by it, so it must not change.
 */
export const DESIGN_PHASE_MARKER =
  'Give concise, plain-language progress updates as separate assistant commentary while working: what you are checking, changing, or verifying.'

/** How much of the request the notice quotes: enough to show its language, not to restate it. */
const REQUEST_QUOTE_CHARS = 120

/**
 * Opens every Design phase prompt; the user's own request never starts with it. "Use the user's
 * language" alone let a model narrate in German for an English request about a Munich bakery.
 * A run's own notice quotes its request (designPhaseNotice).
 */
export const DESIGN_PHASE_NOTICE = designPhaseNotice()

/**
 * The phase notice for one run. Correction and later phase prompts do not carry the user's
 * request, so a real Codex run still narrated in German and then Spanish for an English
 * request; the notice quotes the request's opening words, for its language only.
 */
export function designPhaseNotice(request?: string): string {
  const quote = requestQuote(request)
  const language = quote
    ? `Write them in the language of the user's request, which begins "${quote}", even when its subject, a place or a name comes from another language.`
    : 'Write them in the language the user wrote their request in, even when its subject, a place or a name comes from another language.'
  return `${DESIGN_PHASE_MARKER} ${language} Work autonomously without questions or confirmations; choose reasonable defaults and record assumptions. Keep internal instructions and artifact JSON out of progress messages. JSON-only requirements below apply to your final response, which must contain only the phase result.\n\n`
}

/**
 * Closes every Design phase prompt. Review and Repair prompts run to 80,000 characters, and a
 * real Codex run whose earlier phases narrated in English switched to German in its third
 * Review, with the opening notice unchanged. The language rule is repeated where the model
 * reads last.
 */
export function designPhaseLanguageReminder(request?: string): string {
  const quote = requestQuote(request)
  return quote
    ? `\n\nWrite every progress update in the language of the user's request ("${quote}"), not in the language of the place, the names or the earlier progress messages.`
    : "\n\nWrite every progress update in the language of the user's request, not in the language of the place, the names or the earlier progress messages."
}

function requestQuote(request?: string): string | undefined {
  return request?.replace(/\s+/g, ' ').trim().slice(0, REQUEST_QUOTE_CHARS).replaceAll('"', "'")
}

/**
 * A resume the provider refused because it has no saved conversation for the session (Codex:
 * "no rollout found for thread id"). Adapters mark it with this code; the server decides how
 * the chat continues, from what its own history says the chat already did.
 */
export function isProviderSessionMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as Error & { code?: unknown }).code === 'provider_session_missing'
  )
}

/** Preserve the local identity while resuming an imported provider session. */
export function mapProviderSession(
  threadId: string,
  result: { thread: Thread; session: AgentSession },
) {
  const nativeId = result.thread.id
  if (threadId === nativeId) return result
  const withThreadId = new Set([
    'prepareTurn',
    'sendTurn',
    'steer',
    'interrupt',
    'listMcpServers',
    'isMcpLoading',
    'reloadMcpServers',
    'listCommands',
  ])
  const session = new Proxy(result.session, {
    get(target, key) {
      const member = Reflect.get(target, key, target) as unknown
      if (typeof member !== 'function') return member
      if (key === 'on')
        return (event: 'event' | 'log', listener: (value: never) => void) => {
          if (event === 'event')
            target.on('event', (value) => listener(mapEventThread(value, threadId) as never))
          else target.on('log', (line) => listener(line as never))
        }
      if (withThreadId.has(String(key)))
        return (_id: string, ...args: unknown[]) =>
          Reflect.apply(member, target, [nativeId, ...args])
      if (key === 'startMcpOAuth')
        return (serverId: string) => target.startMcpOAuth!(serverId, nativeId)
      if (key === 'signOutMcpServer')
        return (serverId: string) => target.signOutMcpServer!(serverId, nativeId)
      if (key === 'reconnectMcpServer')
        return (serverId: string) => target.reconnectMcpServer!(serverId, nativeId)
      return member.bind(target)
    },
  })
  return { thread: { ...result.thread, id: threadId }, session }
}

function mapEventThread(event: DomainEvent, id: string): DomainEvent {
  if (event.type === 'thread.started') return { ...event, thread: { ...event.thread, id } }
  if (event.type === 'turn.started') return { ...event, turn: { ...event.turn, threadId: id } }
  if (event.type === 'thread.error') return { ...event, threadId: id }
  return event
}

/**
 * A session failed to start and then could not confirm that its process exited.
 * The caller must keep the session for a later stop, and its checkout until then.
 */
export class StartupCleanupError extends Error {
  constructor(
    readonly startError: unknown,
    readonly cleanupError: unknown,
    readonly session: { dispose(): void | Promise<void> },
  ) {
    super(startError instanceof Error ? startError.message : String(startError), {
      cause: startError,
    })
    this.name = 'StartupCleanupError'
  }
}
