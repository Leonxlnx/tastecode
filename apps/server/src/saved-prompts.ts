import { randomUUID } from 'node:crypto'
import { SavedPromptSchema, type SavedPrompt } from '@harness/contracts'
import { z } from 'zod'

/** More than anyone looks through in a menu; it only keeps the stored list bounded. */
export const SAVED_PROMPTS_MAX = 200

export interface SavedPromptsHost {
  read(): string | undefined
  write(value: string): void
  changed(prompts: SavedPrompt[]): void
}

/** The user's saved prompts: a small list in the settings store, in the order they were made. */
export class SavedPrompts {
  readonly #host: SavedPromptsHost
  /** Read when something first asks for them, not while the server starts. */
  #kept: SavedPrompt[] | undefined

  constructor(host: SavedPromptsHost) {
    this.#host = host
  }

  get #list(): SavedPrompt[] {
    return (this.#kept ??= stored(this.#host.read()))
  }

  list(): SavedPrompt[] {
    return [...this.#list]
  }

  /** Keeps a new prompt, or changes the one `id` names. */
  save(request: { id?: string | undefined; name: string; text: string }): SavedPrompt {
    const { id, name, text } = request
    const prompt: SavedPrompt = { id: id ?? randomUUID(), name, text }
    if (id === undefined) {
      if (this.#list.length >= SAVED_PROMPTS_MAX)
        throw new Error(`There is room for ${SAVED_PROMPTS_MAX} saved prompts. Remove one first.`)
      this.#keep([...this.#list, prompt])
      return prompt
    }
    if (!this.#list.some((one) => one.id === id))
      throw new Error('That saved prompt no longer exists.')
    this.#keep(this.#list.map((one) => (one.id === id ? prompt : one)))
    return prompt
  }

  remove(id: string): void {
    const left = this.#list.filter((one) => one.id !== id)
    if (left.length < this.#list.length) this.#keep(left)
  }

  #keep(list: SavedPrompt[]): void {
    this.#host.write(JSON.stringify(list))
    this.#kept = list
    this.#host.changed(this.list())
  }
}

/** What was stored, entry by entry: one that can't be read never takes the others with it. */
function stored(value: string | undefined): SavedPrompt[] {
  if (value === undefined) return []
  try {
    return z
      .array(z.unknown())
      .parse(JSON.parse(value))
      .flatMap((entry) => {
        const prompt = SavedPromptSchema.safeParse(entry)
        return prompt.success ? [prompt.data] : []
      })
  } catch {
    return []
  }
}
