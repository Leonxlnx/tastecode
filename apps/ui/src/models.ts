/**
 * The agents' models, for the model picker (ModelPicker.tsx) and the chat box: each agent's
 * own list, as the agents service reports it (`Agent.models`). The picker shows only those
 * of the agents you're signed in to (`usable`; the user's ask: no providers you have no
 * account with). What it says about each model (its ratings, its context window) is shown
 * only where the agent reports it. Also the models you picked lately and the ones you
 * pinned, kept in localStorage.
 *
 * A model's `id` here is the picker's key for it: its agent and the agent's own id for it
 * (`model`), since two agents can list a model by the same id.
 */
import type { Agent, AgentId, AgentModel } from '@yolren/contracts'
import { agentsNow, logoFor } from './agents'
import { sameSource } from './engine/core/sources'
import { factsOf, type Fact } from './features/agentset/about'

export type Model = {
  /** The picker's key: `<agent>:<the agent's id, URI-encoded>`. */
  id: string
  /** The agent's own id for it, as `ChatSetup.model` carries it. */
  model: string
  name: string
  /** What is known about it, for the picker's card (features/agentset/about.ts). */
  facts?: Fact[]
  /** How hard it can think, low to high; empty: no effort control. */
  efforts: string[]
  /** The level it starts on. */
  effort?: string
  default?: boolean
  /** It hears a voice message as the recording itself (TasteCode's, features/voice). */
  audio?: boolean
  /** A newer generation of its family is listed: the picker folds it under "Older models". */
  older?: boolean
}
export type Provider = { id: AgentId; name: string; logo: string; models: Model[] }
export type Entry = Model & { provider: Provider }

/** The picker's key for an agent's model (dev's `modelChoiceKey`). */
export const modelKey = (agent: AgentId, model: string) =>
  `${agent}:${encodeURIComponent(model || 'automatic')}`

/** The agent and the agent's own model id a key names. */
export function parseModelKey(key: string): { agent: AgentId; model: string } | null {
  const at = key.lastIndexOf(':')
  if (at <= 0) return null
  try {
    const model = decodeURIComponent(key.slice(at + 1))
    return { agent: key.slice(0, at), model: model === 'automatic' ? '' : model }
  } catch {
    return null
  }
}

// Each agents.state brings a new array and new agents. Share the derived lists across the
// chat box and picker until then, without keeping past snapshots alive.
function cached<K extends object, V>(build: (key: K) => V) {
  const cache = new WeakMap<K, V>()
  return (key: K) => {
    const saved = cache.get(key)
    if (saved !== undefined) return saved
    const value = build(key)
    cache.set(key, value)
    return value
  }
}

// The full list and the one with hidden models removed share the same model facts.
const modelFacts = cached((model: AgentModel) => factsOf(model))

/** An agent as the picker lists it. */
const providerOf = cached((agent: Agent): Provider => {
  const provider: Provider = { id: agent.id, name: agent.name, logo: logoFor(agent), models: [] }
  const older = olderOnes(agent.models ?? [])
  provider.models = (agent.models ?? []).map((model) => ({
    id: modelKey(agent.id, model.id),
    model: model.id,
    name: model.name,
    facts: modelFacts(model),
    efforts: model.efforts,
    ...(model.effort ? { effort: model.effort } : {}),
    ...(model.default ? { default: true } : {}),
    ...(model.audio ? { audio: true } : {}),
    ...(older.has(model.id) ? { older: true } : {}),
  }))
  return provider
})

/** The ids of an agent's models that a newer generation of their family replaced. The agent
    lists its models newest first, so the first of each family it reports is the current one;
    a model that names no family is always current, and so is the agent's default. */
export function olderOnes(models: readonly { id: string; family?: string; default?: boolean }[]) {
  const seen = new Set<string>()
  const older = new Set<string>()
  for (const model of models) {
    if (!model.family) continue
    if (seen.has(model.family) && !model.default) older.add(model.id)
    seen.add(model.family)
  }
  return older
}

/** Every agent's models, in the agents' order. */
const providersOf = cached((agents: Agent[]) => agents.map(providerOf))

/** Every model, with its provider. */
export const modelEntries = cached((providers: Provider[]): Entry[] =>
  providers.flatMap((provider) => provider.models.map((model) => ({ ...model, provider }))),
)

/** Whether an agent can take a chat now: it's there, nothing is wrong with it, and you're
    signed in to it. Read only once the first full roster is in (`usable`), so an account
    whose sign-in is still unknown then is one its tool couldn't tell (or that has no sign-in
    here): it isn't held back for good. */
export const canRun = (agent: Agent) =>
  agent.installed !== false &&
  !agent.problem &&
  agent.accounts.some((account) => account.signedIn !== false)

/** Whether an agent is known to be able to take a chat before the first full roster is in:
    it's there, nothing is wrong with it, and the account work goes to has answered that it's
    signed in. */
export const readyNow = (agent: Agent) =>
  agent.installed === true &&
  !agent.problem &&
  (agent.accounts.find((account) => account.id === agent.active) ?? agent.accounts[0])?.signedIn ===
    true

/** The providers you can use: the agents that can run and have models to pick. Before the
    first full roster is in (`complete` false) only those already known to be ready
    (`readyNow`), so the picker fills in as they answer; then every one that can run
    (`canRun`). Without the models you hid (Settings › Models). None while nothing is known;
    with nothing signed in the picker says so. */
export function usable(agents: Agent[], known: boolean, complete = true): Provider[] {
  if (!known) return noProviders
  return complete ? available(agents) : earlyProviders(agents)
}

/** An agent with only the models you left in the picker (Settings › Models). */
const shownOnly = (agent: Agent): Agent =>
  agent.models?.some((model) => model.hidden)
    ? { ...agent, models: agent.models.filter((model) => !model.hidden) }
    : agent

const forPicker = (ready: (agent: Agent) => boolean) =>
  cached((agents: Agent[]) =>
    agents
      .filter(ready)
      .map((agent) => providerOf(shownOnly(agent)))
      .filter((provider) => provider.models.length > 0),
  )
const noProviders: Provider[] = []
const available = forPicker(canRun)
const earlyProviders = forPicker(readyNow)

/** An agent as last heard, by any of its names (`claude` is Claude Code's older one). */
export function agentOf(id: AgentId): Agent | undefined {
  return agentsNow().agents.find((agent) => agent.id === id || sameSource(agent.id, id))
}

/** An agent's models that what you typed (`/model`) could mean: the one with that id or name,
    else every one with it in its name or id. Case doesn't matter. */
export function modelsNamed(agent: Agent, typed: string) {
  const text = typed.trim().toLowerCase()
  if (!text) return []
  const models = agent.models ?? []
  const exact = models.find(
    (model) => model.id.toLowerCase() === text || model.name.toLowerCase() === text,
  )
  if (exact) return [exact]
  return models.filter(
    (model) => model.name.toLowerCase().includes(text) || model.id.toLowerCase().includes(text),
  )
}

/** The model a new chat starts on: the first usable agent's own default. */
export function defaultModel(): string {
  const { agents, known, complete } = agentsNow()
  // Before the first full roster, the first to answer isn't the first in order: none yet.
  const first = usable(agents, known && complete)[0]
  return (first?.models.find((model) => model.default) ?? first?.models[0])?.id ?? ''
}

/** A model by its key, or the default one; with no agent listing any, a stand-in that names
    what the key names. Until the first full roster is in, only a model of an agent already
    known to be ready (`readyNow`); any other key gives a stand-in with no name and no agent:
    nothing is picked yet (the box's look while nothing is known; it can't send). */
export function modelById(id: string): Entry {
  const { agents, known, complete } = agentsNow()
  if (!known) return standIn(id, '', undefined)
  if (!complete)
    return (
      modelEntries(usable(agents, true, false)).find((model) => model.id === id) ??
      standIn(id, '', undefined)
    )
  const all = modelEntries(providersOf(agents))
  const found = all.find((model) => model.id === id)
  if (found) return found
  const usableOnes = modelEntries(usable(agents, true))
  const fallback =
    usableOnes.find((model) => model.id === defaultModel()) ?? usableOnes[0] ?? all[0]
  if (fallback) return fallback
  const parsed = parseModelKey(id)
  return standIn(
    id,
    parsed?.agent ?? '',
    agents.find((one) => one.id === parsed?.agent),
  )
}

/** A model no agent lists (yet): named by its key, under the agent given (none: no agent). */
function standIn(id: string, agentId: AgentId, agent: Agent | undefined): Entry {
  const parsed = agentId ? parseModelKey(id) : null
  return {
    id,
    model: parsed?.model ?? '',
    name: parsed?.model || '',
    efforts: [],
    provider: {
      id: agentId,
      name: agent?.name ?? '',
      logo: logoFor(agent),
      models: [],
    },
  }
}

/**
 * The model a new chat's box starts on. As soon as the one you used last is known to be ready
 * (its agent installed, signed in by its own answer, and listing that model), that one, without
 * waiting for the other agents. Otherwise none until the first full roster is in; then the one
 * you used last if its agent can run (that agent's default where the model is gone), else the
 * default of the first agent that can, in the roster's order, else the one you used last (the
 * box says why it can't run). Never another agent's because its list happened to come first.
 */
export function startModel({ agents, known, complete } = agentsNow()): string {
  if (!known) return ''
  if (!complete) {
    const used = lastChatModel()
    const early = used
      ? modelEntries(usable(agents, true, false)).find((m) => m.id === used)
      : undefined
    return early?.id ?? ''
  }
  const ready = usable(agents, true)
  const last = lastChatModel() ?? defaultModel()
  const parsed = parseModelKey(last)
  const own = parsed
    ? ready.find((one) => one.id === parsed.agent || sameSource(one.id, parsed.agent))
    : undefined
  const pick = (provider: Provider) =>
    (
      provider.models.find((model) => model.id === last) ??
      provider.models.find((model) => model.default) ??
      provider.models[0]
    )?.id ?? ''
  if (own) return pick(own)
  if (ready[0]) return pick(ready[0])
  return last
}

/** The model an agent goes on with when the agent itself is picked, not one of its models: the one
    you used there last, else its own default. */
export function startsOn(provider: Provider): Model | undefined {
  const used = loadRecent()
    .map((id) => provider.models.find((model) => model.id === id))
    .find(Boolean)
  return used ?? provider.models.find((model) => model.default) ?? provider.models[0]
}

/** A model's version, for the effort's tab: "Opus 5.5" gives "5.5"; none without one. */
export function versionOf(name: string) {
  return name.match(/\d+(?:\.\d+)?/)?.[0] ?? ''
}

const RECENT_MAX = 3
const RECENT_KEY = 'yolren.models.recent'

/** The models you picked lately, newest first (per origin, like the modules' order). Ones no
    agent lists are left to the picker, which shows only listed models. */
export function loadRecent(): string[] {
  const saved = savedRecent()
  return saved.length ? saved : [defaultModel()]
}

/** The models you picked lately as kept: none when you haven't picked any. */
export function savedRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    if (Array.isArray(saved))
      return saved
        .filter((id): id is string => typeof id === 'string' && !!parseModelKey(id))
        .slice(0, RECENT_MAX)
  } catch {}
  return []
}

const PINNED_KEY = 'yolren.models.pinned'

export function loadPinned(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PINNED_KEY) ?? '[]')
    if (Array.isArray(saved))
      return saved.filter((id): id is string => typeof id === 'string' && !!parseModelKey(id))
  } catch {}
  return []
}

export function pinModel(id: string, on: boolean) {
  const rest = loadPinned().filter((other) => other !== id)
  const next = on ? [...rest, id] : rest
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(next))
  } catch {}
  return next
}

const CHAT_KEY = 'yolren.models.chat'

/** The model the chat box last picked: what the next new chat starts on. The recent ones hold
    every picker's, a side chat's and a schedule's too. Until one is kept for itself, the
    newest of those; undefined: none picked yet. */
export function lastChatModel(): string | undefined {
  let kept: string | null = null
  try {
    kept = localStorage.getItem(CHAT_KEY)
  } catch {}
  if (kept === null) return savedRecent()[0]
  return parseModelKey(kept) ? kept : undefined
}

/** Keeps the model the chat box picked, for the chats after it. */
export function rememberChatModel(id: string) {
  try {
    localStorage.setItem(CHAT_KEY, id)
  } catch {}
  return rememberModel(id)
}

/** Puts a model any picker picked before the recent ones. The chat box's own stays as it was. */
export function rememberModel(id: string) {
  try {
    if (localStorage.getItem(CHAT_KEY) === null)
      localStorage.setItem(CHAT_KEY, lastChatModel() ?? '')
  } catch {}
  const next = [id, ...loadRecent().filter((other) => other !== id && other)].slice(0, RECENT_MAX)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {}
  return next
}

/** What an effort level is called: the chat box's names for the levels it always had,
    TasteCode's way of naming any other ("x" for extra), and Default for none. */
const EFFORT_NAMES: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}
export function effortName(effort: string) {
  if (!effort) return 'Default'
  return (
    EFFORT_NAMES[effort] ??
    effort
      .replace(/[_-]+/g, ' ')
      .replace(/\bx([a-z])/gi, (_, letter: string) => `extra ${letter}`)
      .replace(/\b\w/g, (letter) => letter.toUpperCase())
  )
}

/** An effort that is a way of working, not one more level: `persistent` keeps the agent going on
    a long task. It takes the level's place on the wire, so the chat box shows it as a switch
    beside the levels and keeps the level under it (features/agentset/modes.tsx). */
export const isEffortMode = (effort: string) => effort.toLowerCase() === 'persistent'

export const levelsOf = (efforts: string[]) => efforts.filter((one) => !isEffortMode(one))

const LEVEL_KEY = 'yolren.models.level'
const levelListeners = new Set<() => void>()
/** The same for each chat it was turned on in since the window opened. */
const levelIn = new Map<string, string>()

/** The level under a mode of effort: what comes back when it is turned off. '' for none yet. A
    chat has its own; where it isn't known, the last one kept anywhere is the best guess. */
export function levelUnder(chat?: string): string {
  const own = chat === undefined ? undefined : levelIn.get(chat)
  if (own !== undefined) return own
  try {
    return localStorage.getItem(LEVEL_KEY) ?? ''
  } catch {
    return ''
  }
}

export function keepLevelUnder(level: string, chat?: string) {
  if (chat !== undefined) levelIn.set(chat, level)
  try {
    localStorage.setItem(LEVEL_KEY, level)
  } catch {}
  for (const listener of levelListeners) listener()
}

export function onLevelUnder(listener: () => void) {
  levelListeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    levelListeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

/** The effort to carry to another model (dev's `resolveReasoningEffort`): the top stays the
    top, a level both have stays, else the same place on the new scale, else its default. A mode
    of effort stays on a model that has it and gives way to the level under it on one that
    doesn't; no level ever turns into one. */
export function carryEffort(
  effort: string,
  from: Model | undefined,
  to: Model,
  chat?: string,
): string {
  if (isEffortMode(effort)) {
    if (to.efforts.includes(effort)) return effort
    effort = levelUnder(chat)
  }
  const next = levelsOf(to.efforts)
  if (next.length === 0) return ''
  const fallback = to.effort && next.includes(to.effort) ? to.effort : next[0]!
  if (!effort) return fallback
  const was = levelsOf(from?.efforts ?? [])
  const at = was.indexOf(effort)
  if (was.length > 1 && at === was.length - 1) return next[next.length - 1]!
  if (next.includes(effort)) return effort
  if (at >= 0 && was.length > 1)
    return next[Math.round((at / (was.length - 1)) * (next.length - 1))]!
  return fallback
}
