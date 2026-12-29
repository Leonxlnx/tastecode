/** How long an answer is kept for a window that asks for it again. */
export const ANSWER_KEPT_MS = 10 * 60_000
/** The most answers kept; what is still being worked on is never dropped. */
export const MOST_ANSWERS = 300

type Asked = {
  answer: Promise<unknown>
  /** When it was answered; not yet while this is undefined. */
  at?: number
}

/**
 * What a window asked for, by a key only that one thing has, so that asking again never does it
 * again. The line can go between question and answer, on a busy computer above all, and the
 * window then cannot know whether its message reached the agent. It asks the same once more:
 * here that joins the work under way, or gets the answer that was lost.
 */
export class AnswerBook {
  #asked = new Map<string, Asked>()

  /**
   * `work`'s answer; run only the first time. `failures` says whether a refusal is an answer
   * too: true for the same question sent again, false where a new try may ask by the same key.
   */
  once<Result>(
    key: string,
    work: () => Promise<Result>,
    { failures }: { failures: boolean },
  ): Promise<Result> {
    const before = this.#asked.get(key)
    if (before && !(before.at !== undefined && Date.now() - before.at > ANSWER_KEPT_MS))
      return before.answer as Promise<Result>
    const answer = work()
    const asked: Asked = { answer }
    this.#asked.set(key, asked)
    answer.then(
      () => this.#answered(key, asked),
      () => {
        if (failures) this.#answered(key, asked)
        else if (this.#asked.get(key) === asked) this.#asked.delete(key)
      },
    )
    return answer
  }

  /** What is still being worked on under keys that begin with `prefix`, by the rest of the key. */
  underWay(prefix: string): string[] {
    return [...this.#asked].flatMap(([key, { at }]) =>
      at === undefined && key.startsWith(prefix) ? [key.slice(prefix.length)] : [],
    )
  }

  #answered(key: string, asked: Asked): void {
    if (this.#asked.get(key) !== asked) return
    const now = Date.now()
    asked.at = now
    // In the order they were answered: the oldest go first.
    this.#asked.delete(key)
    this.#asked.set(key, asked)
    let over = this.#asked.size - MOST_ANSWERS
    for (const [other, { at }] of this.#asked) {
      if (at === undefined) continue
      if (over <= 0 && now - at <= ANSWER_KEPT_MS) break
      this.#asked.delete(other)
      over -= 1
    }
  }
}
