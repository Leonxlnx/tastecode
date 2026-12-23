type CloseQuestionOptions = {
  /** How many terminals run a program that would end with the window. */
  busy: () => Promise<number>
  /** Asks the person; true closes the window. */
  ask: (programs: number) => Promise<boolean>
  close: () => void
}

/**
 * On macOS a closed window takes its terminals along while the app and its agents go on, so a
 * dev server or a build would end without a word. A close waits here for the person's answer
 * when one runs. Elsewhere the window only hides and its terminals live on.
 */
export class CloseQuestion {
  readonly #options: CloseQuestionOptions
  #asking = false
  #answered = false

  constructor(options: CloseQuestionOptions) {
    this.#options = options
  }

  /** Whether this close waits; it is made again once nothing speaks against it. */
  holds(event: { preventDefault(): void }): boolean {
    if (this.#answered) return false
    event.preventDefault()
    if (!this.#asking) void this.#ask()
    return true
  }

  async #ask(): Promise<void> {
    this.#asking = true
    try {
      const programs = await this.#options.busy()
      this.#answered = programs === 0 || (await this.#options.ask(programs))
    } catch {
      // A question that cannot be asked must not keep the window open for good.
      this.#answered = true
    } finally {
      this.#asking = false
    }
    if (this.#answered) this.#options.close()
  }
}

/** The question in words. */
export function closeWarning(programs: number): string {
  return programs === 1
    ? 'A program is still running in Terminal. Closing the window ends it.'
    : `${programs} programs are still running in Terminal. Closing the window ends them.`
}
