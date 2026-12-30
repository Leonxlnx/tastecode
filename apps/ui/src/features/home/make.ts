/**
 * Has your agent draw what stands over New chat's box: the wish goes to it in a quiet chat, on the
 * model chosen there (who.ts), and the drawing is taken from its answer (drawing.ts). The chats are
 * looked at from here and not from the page, so a drawing also comes while you work on something
 * else, or after a restart.
 */
import { chatNow, deleteChat, stopChat } from '../../chat/store'
import { sameSource } from '../../engine/core/sources'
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
import { ask, EVERY_MS, heardIn } from './quiet'
import { agentIn, whoIsAsked, whoOf } from './who'
import { hasBlockedWord } from './words-clean'

/** An agent hears this often what is wrong with its drawing. */
const MOST_TRIES = 2

/** What the pictures of each were, to ask with them once more. For as long as the window is open. */
const wentWith = new Map<string, readonly Picture[]>()
export const picturesOf = (one: Drawing) => wentWith.get(one.id) ?? []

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
  const by = whoOf(whoIsAsked())
  const chat = ask(by, null, askFor(wish, new Date(), pictures.length), pictures)
  const id = crypto.randomUUID()
  const before = { face: was, drawing }
  wentWith.set(id, pictures)
  const over = addDrawing({
    ...{ id, wish, svg: '', chat, by, state: 'drawing', before },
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

/**
 * Has one changed: in the chat it was made in as long as the same agent is asked. Another one gets
 * the drawing in hand, in a chat of its own.
 */
export function redraw(one: Drawing, change: string, pictures: readonly Picture[] = []) {
  if (!mayAsk(change)) return
  wentWith.set(one.id, pictures)
  const by = whoOf(whoIsAsked())
  const [asked, made] = [agentIn(by), agentIn(one.by) ?? chatNow(one.chat).summary?.agent]
  if (asked && made && !sameSource(asked, made)) return tryAgain({ ...one, change })
  ask(by, one.chat, askToChange(change, pictures.length), pictures)
  changeDrawing(one.id, {
    ...{ state: 'drawing', change, by, tries: 0, problem: undefined },
    pictures: pictures.length || undefined,
  })
  watch()
}

/** What failed, once more and in a new chat: with the drawing in hand where only a change failed. */
export function tryAgain(one: Drawing) {
  deleteChat(one.chat)
  const pictures = picturesOf(one)
  const many = pictures.length
  const by = whoOf(whoIsAsked())
  const chat = ask(
    by,
    null,
    one.svg && one.change
      ? askToChangeThis(one.svg, one.wish, one.change, new Date(), many)
      : askFor(one.wish, new Date(), many),
    pictures,
  )
  changeDrawing(one.id, {
    chat,
    by,
    change: one.change,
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
  const heard = heardIn(one.chat, one.seen)
  if (!heard) return
  // Chats can be deleted. What is there to be changed is enough to go on in another.
  if ('missing' in heard) return one.svg ? tryAgain(one) : failed(one, 'Its chat is gone.')
  if (heard.turn) changeDrawing(one.id, { seen: heard.turn })
  if ('problem' in heard) return failed(one, heard.problem)
  const taken = drawingIn(heard.text)
  if (taken.refused) return failed(one, 'Your agent would rather not draw that.')
  if (taken.svg)
    return changeDrawing(one.id, {
      svg: taken.svg,
      ...(one.svg ? { was: one.svg } : {}),
      state: 'done',
      change: undefined,
    })
  const tries = (one.tries ?? 0) + 1
  changeDrawing(one.id, { tries })
  if (tries > MOST_TRIES) return failed(one, 'What it drew can’t be shown.')
  // By whoever drew it, also where another one was chosen since.
  ask(one.by ?? whoOf(whoIsAsked()), one.chat, askAgain(taken.problem!))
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
