/**
 * What you are told, and where. News of a chat goes to the system while the window is away, into
 * the window while you are in it but look at something else, and nowhere when you see it happen.
 * The choices (choices.ts) and a muted chat hold both back alike.
 */
import type { ChatSummary, NotificationState, SentNote } from '@yolren/contracts'
import { finishedWords, lostWords } from '../../chat/background-words'
import { isMainWindow } from '../../windowKind'
import { isMuted } from '../sidebar/muted'
import { notifyAbout, type NewsKind } from './choices'
import { inFront, onFront } from './front'
import { dropHere, showHere, type HereKind } from './here'
import type { News } from './news'
import { placeTag, sideTag } from './places'
import {
  canOpenNotificationSettings,
  notificationState,
  openNotificationSettings,
  showNotification,
  showUrgent,
  takeBack,
} from './system'
import { heldWords, SYSTEM } from './words'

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
  const urgent = note.kind === 'needs'
  if (showNotification(note.title, note.body, note.tag, urgent) && urgent)
    void notificationState().then(heardOf)
}

/** One whose sender wants to know what came of it: in the window (`here`), or what the system did. */
export async function sendUrgent(
  note: Omit<Note, 'kind'> & { kind: HereKind },
): Promise<SentNote | 'here'> {
  if (inFront() && isMainWindow()) {
    showHere(note)
    return 'here'
  }
  const came = await showUrgent(note.title, note.body, note.tag)
  heardOf(came.state)
  return came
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

/** What a note of this chat goes by, and is named. */
export const noteOf = (chat: ChatSummary) => ({
  tag: tagOf(chat),
  title: chat.title || (chat.kind === 'side' ? 'Side chat' : 'New chat'),
})

export function tellNews(news: News) {
  const { chat, kind } = news
  if (isMuted(chat.id)) return
  tellNote({ ...noteOf(chat), kind, body: wordsFor(news) })
}

export const untellNews = (chat: ChatSummary) => untell(tagOf(chat))

/*
 * The system can hold notifications back without a word (Do not disturb, or switched off for the
 * app). Where it did with one that needed you, the window says so once you are back in it, with
 * the way to the system's own page: once for each reason, until that one was gone.
 */
const SAID_KEY = 'yolren.notify.held'
const HELD_TAG = placeTag('general')
const HOLDS = ['quiet', 'list-only', 'app-off', 'all-off'] as const satisfies NotificationState[]
type Hold = (typeof HOLDS)[number]
const holdIn = (state: NotificationState): Hold | undefined => HOLDS.find((one) => one === state)

function saidOf(): string[] {
  try {
    return (localStorage.getItem(SAID_KEY) ?? '').split(' ').filter(Boolean)
  } catch {
    return []
  }
}
function keepSaid(said: readonly string[]) {
  try {
    localStorage.setItem(SAID_KEY, said.join(' '))
  } catch {}
}

/** One that needed you was held back, and the window has not said why yet. */
let owes = false

/** What the system did with one that needed you. */
function heardOf(state: NotificationState) {
  solvedBy(state)
  const hold = holdIn(state)
  if (!hold || saidOf().includes(hold)) return
  owes = true
  if (inFront()) void sayHeld()
}

/** Nothing is held back now: a reason that comes again is said again. */
export function solvedBy(state: NotificationState) {
  if (state !== 'on' && state !== 'urgent-only') return
  owes = false
  if (saidOf().length) keepSaid([])
  dropHere(HELD_TAG)
}

async function sayHeld() {
  if (!owes) return
  owes = false
  // It may be over by now, also changed on the system's page just before.
  const state = await notificationState(true)
  solvedBy(state)
  const hold = holdIn(state)
  const words = heldWords(state)
  const said = saidOf()
  if (!hold || !words || said.includes(hold)) return
  if (!inFront()) return void (owes = true)
  keepSaid([...said, hold])
  showHere({
    tag: HELD_TAG,
    kind: 'needs',
    title: words.label,
    body: 'You missed a notification',
    ...(canOpenNotificationSettings()
      ? { action: { label: `Open ${SYSTEM} settings`, act: openNotificationSettings } }
      : {}),
  })
}

onFront(() => void sayHeld())
