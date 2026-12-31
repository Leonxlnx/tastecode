/**
 * What you are told, and where. News of a chat goes to the system while the window is away, into
 * the window while you are in it but look at something else, and nowhere when you see it happen.
 * The choices (choices.ts) and a muted chat hold both back alike.
 */
import type { ChatSummary, NotificationState } from '@yolren/contracts'
import { finishedWords, lostWords } from '../../chat/background-words'
import { PRODUCT_NAME } from '../../product'
import { isMainWindow } from '../../windowKind'
import { isMuted } from '../sidebar/muted'
import { notifyAbout, type NewsKind } from './choices'
import { inFront, onFront } from './front'
import { dropHere, showHere } from './here'
import type { News } from './news'
import { placeTag, sideTag } from './places'
import { notificationState, showNotification, takeBack } from './system'

export type Note = { tag: string; kind: NewsKind; title: string; body: string }

/** The same words again within moments are the same note. */
const SAME_MS = 5_000
const last = new Map<string, { words: string; at: number }>()

/** As the choices have it. */
export function tellNote(note: Note) {
  if (notifyAbout()[note.kind]) sendNote(note)
}

export function sendNote(note: Note) {
  const words = `${note.title}\n${note.body}`
  const now = Date.now()
  const before = last.get(note.tag)
  if (before?.words === words && now - before.at < SAME_MS) return
  last.set(note.tag, { words, at: now })
  if (inFront() && isMainWindow()) return showHere(note)
  if (showNotification(note.title, note.body, note.tag)) void heardBySystem()
}

/** It was seen, or is true no more: it goes from the window and from the system's list. */
export function untell(tag: string) {
  last.delete(tag)
  dropHere(tag)
  takeBack([tag])
}

/** Said by the roster of the agents (agents.ts): every account of the chat's agent is used up. */
let spent: (chat: ChatSummary) => boolean = () => false
export const knowSpent = (from: typeof spent) => void (spent = from)

export function wordsFor({ chat, kind }: News): string {
  if (kind === 'needs') {
    // What it asks; the bare words where the chat doesn't say.
    const asked = chat.waiting?.at(-1)?.text
    return asked ? `Needs you: ${asked}` : 'Needs you'
  }
  if (kind === 'failed') return spent(chat) ? 'Stopped at its usage limit' : 'Stopped on an error'
  return chat.lost ? lostWords(chat.lost.count) : finishedWords(chat.background, chat.ended?.said)
}

const tagOf = ({ id, kind }: ChatSummary) => (kind === 'side' ? sideTag(id) : id)

export function tellNews(news: News) {
  const { chat, kind } = news
  if (isMuted(chat.id)) return
  const title = chat.title || (chat.kind === 'side' ? 'Side chat' : 'New chat')
  tellNote({ tag: tagOf(chat), kind, title, body: wordsFor(news) })
}

export const untellNews = (chat: ChatSummary) => untell(tagOf(chat))

/*
 * The system can hold notifications back without a word (Do not disturb, or switched off for the
 * app). Said once, in the window, when you are back in it: after that it stands in Settings.
 */
const SAID_KEY = 'yolren.notify.held'
const ASK_EVERY_MS = 10 * 60_000
export const HELD = {
  quiet: 'Do not disturb is on: you missed a notification',
  'list-only': 'Your system keeps notifications off the screen',
  'app-off': 'Your system has notifications switched off',
  'all-off': 'Your system has notifications switched off',
} as const satisfies Partial<Record<NotificationState, string>>
export const isHeld = (state: NotificationState): state is keyof typeof HELD => state in HELD

let asked = -Infinity
let owes: keyof typeof HELD | undefined

async function heardBySystem() {
  const now = Date.now()
  if (now - asked < ASK_EVERY_MS || localStorage.getItem(SAID_KEY)) return
  asked = now
  const state = await notificationState()
  if (isHeld(state)) owes = state
}

onFront(() => {
  if (!owes) return
  const state = owes
  owes = undefined
  try {
    localStorage.setItem(SAID_KEY, '1')
  } catch {
    return
  }
  const tag = placeTag('general')
  showHere({ tag, kind: 'needs', title: PRODUCT_NAME, body: HELD[state] })
})
