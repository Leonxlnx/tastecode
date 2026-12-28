/**
 * Has your agent draw what stands over New chat's box: the wish goes to it in a quiet chat, on the
 * model you used last, and the drawing is taken from its answer (drawing.ts). The chats are looked
 * at from here and not from the page, so a drawing also comes while you work on something else, or
 * after a restart.
 */
import type { ChatSetup } from '@yolren/contracts'
import { newSetup, runnableMode } from '../../chat/outgoing'
import { answerAsk, chatNow, deleteChat, openChat, sendMessage, stopChat } from '../../chat/store'
import { agentOf, lastChatModel, modelById, modelKey } from '../../models'
import { takeAll } from '../answers/drafts'
import { keepDraft } from '../drafts/kept'
import { askAgain, askFor, askToChange, askToChangeThis, drawingIn } from './drawing'
import {
  addDrawing,
  changeDrawing,
  drawingOf,
  drawings,
  dropDrawing,
  type Drawing,
} from './drawings'
import { face, setFace } from './face'
import type { Picture } from './pictures'
import { hasBlockedWord } from './words-clean'

const EVERY_MS = 800
/** An agent hears this often what is wrong with its drawing. */
const MOST_TRIES = 2

/** With a little thought, and with nothing it may do: the drawing is in its answer. */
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

/** What the pictures of each were, to ask with them once more. For as long as the window is open. */
const wentWith = new Map<string, readonly Picture[]>()
export const picturesOf = (one: Drawing) => wentWith.get(one.id) ?? []

/** Whether what draws it can look at a picture; as long as it hasn't said it can't, it can. */
export const seesPictures = () => agentOf(newSetup(lastChatModel()).agent)?.can?.images !== false

const ask = (chat: string | null, text: string, pictures: readonly Picture[] = []) => {
  const parts = [{ text }, ...pictures.map((one) => one.part)]
  return chat
    ? sendMessage(chat, parts, setup())
    : sendMessage(null, parts, setup(), '', undefined, 'inline')
}

/** Whether a wish may go out at all. */
export const mayAsk = (wish: string) => !hasBlockedWord(wish)

/** "I want a cat." as it goes on after "I want". */
export const wishOf = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^i\s+want\s+/i, '')
    .replace(/[.\s]+$/, '')

/** Asks for a new one; it stands there from now on, once there is something of it. */
export function draw(wish: string, pictures: readonly Picture[] = []): string {
  if (!mayAsk(wish)) return ''
  const { face: was, drawing } = face()
  const chat = ask(null, askFor(wish, new Date(), pictures.length), pictures)
  const id = crypto.randomUUID()
  const before = { face: was, drawing }
  wentWith.set(id, pictures)
  const over = addDrawing({
    ...{ id, wish, svg: '', chat, state: 'drawing', before },
    ...(pictures.length ? { pictures: pictures.length } : {}),
  })
  if (over) {
    deleteChat(over.chat)
    wentWith.delete(over.id)
  }
  setFace({ face: 'drawn', drawing: id })
  watch()
  return id
}

/** Has one changed, by the agent that made it. */
export function redraw(one: Drawing, change: string, pictures: readonly Picture[] = []) {
  if (!mayAsk(change)) return
  ask(one.chat, askToChange(change, pictures.length), pictures)
  wentWith.set(one.id, pictures)
  changeDrawing(one.id, {
    ...{ state: 'drawing', change, tries: 0, problem: undefined },
    pictures: pictures.length || undefined,
  })
  watch()
}

/** What failed, once more and in a new chat: with the drawing in hand where only a change failed. */
export function tryAgain(one: Drawing) {
  deleteChat(one.chat)
  const pictures = picturesOf(one)
  const many = pictures.length
  const chat = ask(
    null,
    one.svg && one.change
      ? askToChangeThis(one.svg, one.wish, one.change, new Date(), many)
      : askFor(one.wish, new Date(), many),
    pictures,
  )
  changeDrawing(one.id, {
    chat,
    pictures: many || undefined,
    state: 'drawing',
    tries: 0,
    problem: undefined,
    seen: undefined,
  })
  watch()
}

export function stopDrawing(one: Drawing) {
  stopChat(one.chat)
  if (one.svg) changeDrawing(one.id, { state: 'done', change: undefined })
  else removeDrawing(one)
}

export function takeBack(one: Drawing) {
  if (one.was) changeDrawing(one.id, { svg: one.was, was: undefined })
}

export function removeDrawing(one: Drawing) {
  const now = face()
  if (now.face === 'drawn' && now.drawing === one.id) {
    const before = one.before
    const there = before?.face !== 'drawn' || !!drawingOf(before.drawing)?.svg
    setFace(before && there ? before : { face: 'clock', drawing: '' })
  }
  dropDrawing(one.id)
  wentWith.delete(one.id)
  deleteChat(one.chat)
}

const failed = (one: Drawing, problem: string) =>
  changeDrawing(one.id, { state: 'failed', problem })

function look(one: Drawing) {
  // A message that wasn't sent never gets an answer.
  const back = [...takeAll(`inline:${one.chat}`), ...takeAll(one.chat)].at(-1)
  if (back) {
    keepDraft(one.chat, '')
    return failed(one, back.why || 'The agent couldn’t be asked.')
  }
  const { summary, data } = chatNow(one.chat)
  if (!data) return openChat(one.chat)
  // Chats can be deleted. What is there to be changed is enough to go on in another.
  if (data.missing) return one.svg ? tryAgain(one) : failed(one, 'Its chat is gone.')
  if (data.failed !== undefined) return failed(one, 'Its chat couldn’t be read.')
  // It was told to use nothing: what it asks for all the same it doesn't get, and it goes on.
  for (const item of data.items)
    if (item.kind === 'tool' && item.state === 'asking') answerAsk(one.chat, item.id, false)
  if (!data.loaded || summary?.state === 'running' || summary?.state === 'waiting') return
  const asked = data.items.findLastIndex((item) => item.kind === 'user')
  const turn = data.items.slice(asked + 1).findLast((item) => item.kind === 'turn')
  if (turn?.kind !== 'turn' || turn.id === one.seen) return
  if (turn.state === 'stopped') {
    changeDrawing(one.id, { seen: turn.id })
    return failed(one, turn.cut ? 'The app closed before it was done.' : 'It was stopped.')
  }
  if (turn.state === 'failed') {
    changeDrawing(one.id, { seen: turn.id })
    return failed(one, turn.error ?? 'The agent stopped on an error.')
  }
  const answer = data.items
    .slice(asked + 1)
    .flatMap((item) => (item.kind === 'text' ? [item.text] : []))
    .join('\n\n')
  const taken = drawingIn(answer)
  if (taken.refused) {
    changeDrawing(one.id, { seen: turn.id })
    return failed(one, 'Your agent would rather not draw that.')
  }
  if (taken.svg)
    return changeDrawing(one.id, {
      svg: taken.svg,
      ...(one.svg ? { was: one.svg } : {}),
      state: 'done',
      change: undefined,
      seen: turn.id,
    })
  const tries = (one.tries ?? 0) + 1
  changeDrawing(one.id, { seen: turn.id, tries })
  if (tries > MOST_TRIES) return failed(one, 'What it drew can’t be shown.')
  ask(one.chat, askAgain(taken.problem!))
}

let timer = 0
/** Looks after what is being drawn, for as long as something is. */
export function watch() {
  if (timer) return
  const tick = () => {
    for (const one of drawings()) if (one.state === 'drawing') look(one)
    if (drawings().some((one) => one.state === 'drawing')) return
    clearInterval(timer)
    timer = 0
  }
  if (!drawings().some((one) => one.state === 'drawing')) return
  timer = window.setInterval(tick, EVERY_MS)
}
