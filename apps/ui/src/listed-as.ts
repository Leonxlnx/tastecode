/**
 * Which of an agent's listed models a chat's saved one is. Another app, or an earlier version
 * of the agent, can have saved the same model by another id: T3 Code has `gemini-4-neon` and
 * `claude-opus-5-5` where the agents here list `gemini-4-neon-high` and `opus` (Opus 5.5).
 */
type Listed = { id: string; name: string }

const EFFORT = /-(?:none|minimal|low|medium|high|xhigh|max)$/
const VERSION = /^\d+(?:\.\d+)*$/

/** An id or a name in the words both have: no maker, context window, date or effort level. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\[1m\]$/, '')
    .replace(/-\d{8}$/, '')
    .replace(EFFORT, '')
    .split(/[\s._-]+/)
    .filter((word) => word && word !== 'claude')
}

const sameWords = (a: string[], b: string[]) => a.length > 0 && a.join(' ') === b.join(' ')
const lineOf = (words: string[]) => words.filter((word) => !VERSION.test(word))
const versionOf = (words: string[]) => words.filter((word) => VERSION.test(word)).map(Number)

function newerFirst(a: number[], b: number[]): number {
  for (let at = 0; at < Math.max(a.length, b.length); at++) {
    const by = (b[at] ?? 0) - (a[at] ?? 0)
    if (by) return by
  }
  return 0
}

/** The model by its id, else the same one under another id: never another version of it. */
export function sameModel<T extends Listed>(models: readonly T[], id: string): T | undefined {
  const wanted = wordsOf(id)
  return (
    models.find((model) => model.id === id) ??
    models.find((model) => sameWords(wordsOf(model.id), wanted)) ??
    models.find((model) => sameWords(wordsOf(model.name), wanted))
  )
}

/** The model by its id, else the same one under another id, else, once the agent no longer
    offers it, the newest of its line (GPT-5.6-Sol: GPT-6.2-Sol). */
export function listedAs<T extends Listed>(models: readonly T[], id: string): T | undefined {
  const same = sameModel(models, id)
  if (same) return same
  const wanted = wordsOf(id)
  const line = lineOf(wanted)
  const version = versionOf(wanted)
  if (!version.length) return undefined
  return models
    .flatMap((model) => {
      const words = [wordsOf(model.id), wordsOf(model.name)].find(
        (each) => versionOf(each).length > 0 && sameWords(lineOf(each), line),
      )
      return words && newerFirst(versionOf(words), version) < 0
        ? [{ model, version: versionOf(words) }]
        : []
    })
    .sort((a, b) => newerFirst(a.version, b.version))[0]?.model
}

/** What the models of a history are called: as the agent lists them, a model it no longer lists
    by its id, and two that would go by one name by their ids. */
export function usedNames(models: readonly Listed[], used: readonly { name: string }[]): string[] {
  return apart(
    used.map((one) => sameModel(models, one.name)?.name ?? one.name),
    used,
  )
}

/** The same where several agents are counted as one: a model only one of them lists says whose. */
export function usedNamesOf(
  agents: readonly { name: string; models?: readonly Listed[] | undefined }[],
  used: readonly { name: string }[],
): string[] {
  const names = used.map((one) => {
    const found = agents.flatMap(({ name, models = [] }) => {
      const model = sameModel(models, one.name)
      return model ? [{ model: model.name, of: name }] : []
    })
    if (!found[0]) return one.name
    return found.length === 1 ? `${found[0].model} · ${found[0].of}` : found[0].model
  })
  return apart(names, used)
}

function apart(names: readonly string[], used: readonly { name: string }[]): string[] {
  return names.map((name, at) =>
    names.indexOf(name) === names.lastIndexOf(name) ? name : used[at]!.name,
  )
}
