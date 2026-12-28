import type { QuestionSettings, UserInputRequest } from '@harness/contracts'

/**
 * The agent's questions nobody answers. A chat says whether its agent may ask at all, and how
 * long a question may stand unanswered (`QuestionSettings`). When that time is up, or with
 * questions turned off, the agent is told so as the answer to its own question and goes on
 * alone. An answer is the one thing every engine that can ask takes, so nothing here knows
 * which engine it is.
 *
 * Only questions come through here. A request for permission is never answered for the person.
 */

export const QUESTION_DEFAULTS: QuestionSettings = { ask: true, waitMinutes: null }

/** What the agent reads in place of an answer once the time is up. */
export const unansweredNote = (minutes: number): string =>
  `No answer from the user after ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}: they are away. Do not wait or ask this again. Decide it yourself, prefer the choice that is easy to undo, carry on with the task, and say in your reply what you decided and why.`

/** What it reads where the person turned its questions off. */
export const QUESTIONS_OFF_NOTE =
  'The user has turned questions off for this chat. Decide this yourself, prefer the choice that is easy to undo, carry on with the task, and say in your reply what you decided and why.'

/** How a question ended that the person did not answer (`user_input.resolved`). */
export type LetGo = { by: 'wait'; waitedMinutes: number } | { by: 'off' }

type Open = {
  request: UserInputRequest
  timer?: ReturnType<typeof setTimeout>
  /** When that goes off, and how long it was set for. */
  ends?: { at: number; ofMs: number }
  /** The agent was told to go on, and has not taken that yet. */
  letGo?: LetGo
  /** Nobody was shown it. */
  unseen?: boolean
}

/**
 * The note as the answer to each question that is a choice of the agent's own making. A field to
 * fill in or a secret is none: there the note would be taken for the value itself, so it gets no
 * answer, which every engine reads as "none given".
 */
export function noteFor(request: UserInputRequest, note: string): Record<string, string[]> {
  return Object.fromEntries(
    request.questions
      .filter((one) => one.allowOther && !one.secret && (one.options?.length ?? 0) > 0)
      .map((one) => [one.id, [note]]),
  )
}

const MINUTE = 60_000
/** Answers tried for one question: the note, then none at all. After that the person has it. */
const TRIES = 2

export class QuestionWait {
  readonly #chats = new Map<string, Map<string, Open>>()
  /** Chat -> how often each of its questions was let go: an engine can refuse an answer and ask
      the same again. */
  readonly #tries = new Map<string, Map<string, number>>()

  constructor(
    private readonly host: {
      settings: (threadId: string) => QuestionSettings
      /** Gives the agent its answer. May throw: the chat's session can be gone. */
      answer: (
        threadId: string,
        requestId: string,
        answers: Record<string, string[]>,
        by: LetGo['by'],
      ) => void
      log: (line: string) => void
    },
  ) {}

  /** The agent asked. True: it is told to decide for itself, and nobody is to be shown it. */
  asked(threadId: string, request: UserInputRequest): boolean {
    this.#drop(threadId, request.id)
    const open: Open = { request }
    this.#of(threadId).set(request.id, open)
    const { ask, waitMinutes } = this.host.settings(threadId)
    const tries = this.#triesOf(threadId, request.id)
    if (tries >= TRIES) return false
    if (!ask) {
      // What only the person can give (a password, a field of a form) is asked all the same.
      if (Object.keys(noteFor(request, QUESTIONS_OFF_NOTE)).length === 0) return false
      open.unseen = true
      open.letGo = { by: 'off' }
      // The engine is still in the middle of asking.
      queueMicrotask(() => this.#answer(threadId, open))
      return true
    }
    this.#arm(threadId, open, waitMinutes)
    return false
  }

  /** A question ended. How, if the person did not end it; `unseen`: nobody was shown it. */
  resolved(threadId: string, requestId: string): (LetGo & { unseen?: true }) | undefined {
    const open = this.#chats.get(threadId)?.get(requestId)
    this.#drop(threadId, requestId)
    if (!open?.letGo) return undefined
    return { ...open.letGo, ...(open.unseen ? { unseen: true as const } : {}) }
  }

  /** The person is on it: its time starts over. */
  held(threadId: string, requestId: string): void {
    const open = this.#chats.get(threadId)?.get(requestId)
    if (!open || open.letGo) return
    const { ask, waitMinutes } = this.host.settings(threadId)
    if (ask) this.#arm(threadId, open, waitMinutes)
  }

  /** How much longer it may stand unanswered; null: as long as it takes, or it is closed. */
  left(threadId: string, requestId: string): { leftMs: number; ofMs: number } | null {
    const ends = this.#chats.get(threadId)?.get(requestId)?.ends
    return ends ? { leftMs: Math.max(0, ends.at - Date.now()), ofMs: ends.ofMs } : null
  }

  /** The chat's settings changed: what is open goes by the new ones, its time from now. */
  changed(threadId: string): void {
    const { ask, waitMinutes } = this.host.settings(threadId)
    for (const open of [...(this.#chats.get(threadId)?.values() ?? [])]) {
      if (open.letGo) continue
      if (ask) {
        this.#arm(threadId, open, waitMinutes)
        continue
      }
      clearTimeout(open.timer)
      delete open.ends
      if (Object.keys(noteFor(open.request, QUESTIONS_OFF_NOTE)).length === 0) continue
      open.letGo = { by: 'off' }
      this.#answer(threadId, open)
    }
  }

  /** The chats with a question open. */
  chats(): string[] {
    return [...this.#chats.keys()]
  }

  /** The chat's session ended: nothing of it waits any more. */
  forget(threadId: string): void {
    for (const open of this.#chats.get(threadId)?.values() ?? []) clearTimeout(open.timer)
    this.#chats.delete(threadId)
    this.#tries.delete(threadId)
  }

  dispose(): void {
    for (const threadId of this.chats()) this.forget(threadId)
  }

  #arm(threadId: string, open: Open, minutes: number | null): void {
    clearTimeout(open.timer)
    delete open.ends
    if (minutes === null || this.#triesOf(threadId, open.request.id) >= TRIES) return
    const ofMs = minutes * MINUTE
    open.ends = { at: Date.now() + ofMs, ofMs }
    open.timer = setTimeout(() => {
      open.letGo = { by: 'wait', waitedMinutes: minutes }
      this.#answer(threadId, open)
    }, ofMs)
    open.timer.unref?.()
  }

  #answer(threadId: string, open: Open): void {
    const { request, letGo } = open
    if (!letGo || this.#chats.get(threadId)?.get(request.id) !== open) return
    const tries = this.#triesOf(threadId, request.id)
    const chat = this.#tries.get(threadId) ?? new Map<string, number>()
    chat.set(request.id, tries + 1)
    this.#tries.set(threadId, chat)
    const note = letGo.by === 'wait' ? unansweredNote(letGo.waitedMinutes) : QUESTIONS_OFF_NOTE
    try {
      this.host.answer(threadId, request.id, tries === 0 ? noteFor(request, note) : {}, letGo.by)
    } catch (error) {
      delete open.letGo
      this.host.log(
        `[questions] ${threadId} could not be told to go on: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  #of(threadId: string): Map<string, Open> {
    const chat = this.#chats.get(threadId) ?? new Map<string, Open>()
    this.#chats.set(threadId, chat)
    return chat
  }

  #triesOf(threadId: string, requestId: string): number {
    return this.#tries.get(threadId)?.get(requestId) ?? 0
  }

  #drop(threadId: string, requestId: string): void {
    const chat = this.#chats.get(threadId)
    clearTimeout(chat?.get(requestId)?.timer)
    chat?.delete(requestId)
    if (chat?.size === 0) this.#chats.delete(threadId)
  }
}
