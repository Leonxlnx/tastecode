/**
 * An agent is asked for something in a chat nobody has to see, and what it answers is taken from
 * there: a drawing (make.ts). It has nothing it may do and nobody to ask back.
 */
import type { ChatSetup } from '@yolren/contracts'
import { newSetup, runnableMode } from '../../chat/outgoing'
import { answerAsk, chatNow, openChat, sendMessage } from '../../chat/store'
import { agentOf, lastChatModel, modelById, modelKey } from '../../models'
import { takeAll } from '../answers/drafts'
import { keepDraft } from '../drafts/kept'
import type { Picture } from './pictures'

/** How often a chat is looked at while something is awaited from it. */
export const EVERY_MS = 800

/** With a little thought, and with nothing it may do: what is wanted is in its answer. */
function setup(): ChatSetup {
  const own = newSetup(lastChatModel())
  const efforts = own.agent ? modelById(modelKey(own.agent, own.model)).efforts : []
  return {
    agent: own.agent,
    model: own.model,
    effort: efforts.includes('medium') ? 'medium' : own.effort,
    mode: runnableMode(own.agent || undefined, 'ask'),
    questions: false,
  }
}

/** Whether what is asked can look at a picture; as long as it hasn't said it can't, it can. */
export const seesPictures = () => agentOf(newSetup(lastChatModel()).agent)?.can?.images !== false

/** Asks in a chat, or in a new one. */
export const ask = (chat: string | null, text: string, pictures: readonly Picture[] = []) => {
  const parts = [{ text }, ...pictures.map((one) => one.part)]
  return chat
    ? sendMessage(chat, parts, setup())
    : sendMessage(null, parts, setup(), '', undefined, 'inline')
}

/** `turn` names what was read, so the same answer isn't read twice. */
export type Heard =
  | { text: string; turn: string }
  | { problem: string; turn?: string }
  /** The chat was deleted. */
  | { missing: true }

/** What came of what was asked last; undefined as long as nothing has. */
export function heardIn(chat: string, seen: string | undefined): Heard | undefined {
  // A message that wasn't sent never gets an answer.
  const back = [...takeAll(`inline:${chat}`), ...takeAll(chat)].at(-1)
  if (back) {
    keepDraft(chat, '')
    return { problem: back.why || 'The agent couldn’t be asked.' }
  }
  const { summary, data } = chatNow(chat)
  if (!data) return void openChat(chat)
  if (data.missing) return { missing: true }
  if (data.failed !== undefined) return { problem: 'Its chat couldn’t be read.' }
  // It was told to use nothing: what it asks for all the same it doesn't get, and it goes on.
  for (const item of data.items)
    if (item.kind === 'tool' && item.state === 'asking') answerAsk(chat, item.id, false)
  if (!data.loaded || summary?.state === 'running' || summary?.state === 'waiting') return
  const asked = data.items.findLastIndex((item) => item.kind === 'user')
  const turn = data.items.slice(asked + 1).findLast((item) => item.kind === 'turn')
  if (turn?.kind !== 'turn' || turn.id === seen) return
  if (turn.state === 'stopped')
    return {
      problem: turn.cut ? 'The app closed before it was done.' : 'It was stopped.',
      turn: turn.id,
    }
  if (turn.state === 'failed')
    return { problem: turn.error ?? 'The agent stopped on an error.', turn: turn.id }
  const text = data.items
    .slice(asked + 1)
    .flatMap((item) => (item.kind === 'text' ? [item.text] : []))
    .join('\n\n')
  return { text, turn: turn.id }
}
