import type { Model } from '@harness/contracts'
import { listedAs, usedNames } from '../../../ui/src/listed-as'

const WORD_START = /(^|[\s\-_/(])(\p{Ll})/gu

export function capitalizeWords(text: string): string {
  return text.replace(
    WORD_START,
    (_, before: string, letter: string) => before + letter.toUpperCase(),
  )
}

/** Starts every word of a model name with a capital letter: `Opus 4.7 fast` → `Opus 4.7 Fast`.
 * One known only by its id reads like the listed ones: `claude-opus-5-6` → `Opus 5.6`,
 * `gpt-5.6-sol` → `GPT-5.6-Sol`. */
export function modelLabel(name: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(name)
  if (claude) return capitalizeWords(`${claude[1]} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`)
  return capitalizeWords(name).replace(/^Gpt(?=-)/, 'GPT')
}

const named = (models: readonly Model[]) =>
  models.map((model) => ({ id: model.id, name: model.displayName, model }))

/** The listed model a chat's saved one is, by the desktop's rule: another app or an older
 * version saved the same one under another id, and one no longer offered is the newest of its
 * line. */
export function listedModel(models: readonly Model[], id: string): Model | undefined {
  return listedAs(named(models), id)?.model
}

/** What a chat's model is called where nothing is picked: the listed name of that very model,
 * else its own id. Never a newer one's name. */
export function modelNameOf(models: readonly Model[], id: string): string {
  let names = namesOf.get(models)
  if (!names) namesOf.set(models, (names = new Map()))
  let name = names.get(id)
  if (name === undefined) names.set(id, (name = usedNames(named(models), [{ name: id }])[0]!))
  return name
}
/** Hundreds of chats run on a handful of models, and the list is built again as they change. */
const namesOf = new WeakMap<readonly Model[], Map<string, string>>()
