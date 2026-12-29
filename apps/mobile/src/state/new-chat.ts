import type { ApprovalMode } from '@harness/contracts'
import { connection, projects, sessions } from './app'
import { preferences, type SourceRef } from './catalog'
import { MissingPrompt } from './delivery'
import { IndeterminateError } from '../link/errors'
import type { ThreadSession } from './thread-session'

export type NewChatChoice = {
  projectPath: string
  source: SourceRef
  model: string | undefined
  effort: string | undefined
  /** A faster routing the model offers, such as Fast; absent is the standard one. */
  serviceTier?: string | undefined
  approval: ApprovalMode
  /** Work in a private git checkout instead of the project folder itself. */
  isolate: boolean
}

// A lost first reply belongs to the chat already created on this computer.
let retry: { key: string; threadId: string } | undefined
const newChatKey = (owner: string) => 'new-chat.' + owner
export function forgetNewChatChoice(owner: string): void {
  retry = undefined
  preferences.write(newChatKey(owner), undefined)
}
/** A little over the ten minutes the computer gives git to write a private checkout. */
export const CHECKOUT_TIMEOUT_MS = 11 * 60_000

export function readNewChatChoice(owner?: string): Partial<NewChatChoice> {
  if (!owner) return {}
  return preferences.read<Partial<NewChatChoice>>(newChatKey(owner)) ?? {}
}

export function rememberNewChatChoice(
  choice: NewChatChoice,
  owner = connection.pairing?.key,
): void {
  if (owner) preferences.write(newChatKey(owner), choice)
}

/** The desktop's rule, so a chat reads the same in both lists before its title is generated. */
export function titleFrom(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ')
  return clean.length > 40 ? `${Array.from(clean).slice(0, 40).join('')}…` : clean
}

// Match desktop naming without holding the outbox behind a background model.
export async function nameChat(threadId: string, text: string) {
  const owner = connection.pairing?.key
  const prompt = text.trim()
  const title = titleFrom(prompt) || 'Picture'
  await connection.request('thread.rename', { threadId, title })
  if (!prompt || connection.pairing?.key !== owner) return
  void connection
    .request('backgroundModel.generateTitle', {
      threadId,
      prompt: prompt.slice(0, 40_000),
      expectedTitle: title,
    })
    .then(() => {
      if (connection.pairing?.key === owner) projects.refreshSoon()
    })
    .catch(() => undefined)
}

// A first message needs a real chat id on disk before the computer can receive it.
export async function prepareChat(choice: NewChatChoice, firstPrompt?: string) {
  const { source } = choice
  return connection.request(
    'thread.start',
    {
      ...(firstPrompt ? { firstPrompt } : {}),
      provider: source.provider,
      workspacePath: choice.projectPath,
      approval: choice.approval,
      ...(source.agent ? { agent: source.agent } : {}),
      ...(source.connectionId ? { connectionId: source.connectionId } : {}),
      ...(source.accountId ? { accountId: source.accountId } : {}),
      ...(choice.model ? { model: choice.model } : {}),
      ...(choice.effort ? { effort: choice.effort } : {}),
      ...(choice.serviceTier ? { serviceTier: choice.serviceTier } : {}),
      ...(choice.isolate ? { isolate: true } : {}),
    },
    // Given up earlier, the chat and its checkout would stay on the computer without the prompt.
    choice.isolate ? CHECKOUT_TIMEOUT_MS : undefined,
  )
}

/**
 * Starts a chat and sends its first prompt, the way the desktop does: start,
 * name it after the prompt, send, then let the background model write a better
 * title. The session exists before the prompt goes out, so no event is missed.
 */
export async function startChat(
  choice: NewChatChoice,
  text: string,
  attachments: string[],
  prepared?: { threadId: string; submissionId: string },
): Promise<{ threadId: string; session: ThreadSession }> {
  const owner = connection.pairing?.key
  const key = JSON.stringify([owner, choice, text, attachments])
  const previous = !prepared && retry?.key === key ? retry : undefined
  const { threadId } = prepared ?? previous ?? (await prepareChat(choice))
  if (connection.pairing?.key !== owner) throw Error('This draft belongs to another computer.')
  // The computer keeps the chat's setup from here on; this only seeds the next new chat.
  rememberNewChatChoice(choice)
  projects.touch(threadId)
  const session = sessions.acquire(threadId)
  const localId =
    prepared?.submissionId ?? (previous ? undefined : session.addLocalMessage(text, attachments))
  if (!previous) void nameChat(threadId, text).catch(() => undefined)
  try {
    await session.send(
      text,
      attachments,
      {
        ...(choice.model ? { model: choice.model } : {}),
        ...(choice.effort ? { effort: choice.effort } : {}),
        ...(choice.serviceTier ? { serviceTier: choice.serviceTier } : {}),
      },
      localId,
    )
    if (previous) retry = undefined
  } catch (error) {
    if (!prepared && (error instanceof MissingPrompt || error instanceof IndeterminateError))
      retry = { threadId, key }
    throw error
  } finally {
    sessions.release(threadId)
  }
  return { threadId, session }
}
