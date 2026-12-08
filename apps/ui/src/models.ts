/**
 * The agents' models, for the model picker (ModelPicker.tsx) and the chat box: Claude
 * Code's and Codex's, the two agents Yolren signs in to. The picker shows only those of the
 * agents you're signed in to (`usable`; the user's ask: no providers you have no account
 * with). What it says about each model (its ratings, its context window) is Yolren's own
 * until the agents report it. Also the models you picked lately and the ones you pinned,
 * kept in localStorage.
 */
import type { Agent, AgentId } from '@yolren/contracts'
import claude from './assets/providers/claude-mono.png'
import openai from './assets/providers/openai.png'

export type Model = {
  id: string
  name: string
  /** How it rates, 1 to 5, against the others. */
  smarts: number
  speed: number
  /** Its context window, short ("1M", "200K"). */
  context: string
}
/** `logo`: an image used only for its shape, painted in the text's colour. */
export type Provider = { id: AgentId; name: string; logo: string; models: Model[] }
/** A model with its provider, for lists that mix providers (recent, search). */
export type Entry = Model & { provider: Provider }

export const PROVIDERS: Provider[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    logo: claude,
    models: [
      {
        id: 'fable-5.2',
        name: 'Fable 5.2',
        smarts: 5,
        speed: 2,
        context: '1M',
      },
      {
        id: 'opus-5.5',
        name: 'Opus 5.5',
        smarts: 5,
        speed: 3,
        context: '1M',
      },
      {
        id: 'sonnet-5.5',
        name: 'Sonnet 5.5',
        smarts: 4,
        speed: 4,
        context: '1M',
      },
      {
        id: 'haiku-5.5',
        name: 'Haiku 5.5',
        smarts: 3,
        speed: 5,
        context: '200K',
      },
    ],
  },
  {
    id: 'codex',
    name: 'Codex',
    logo: openai,
    models: [
      {
        id: 'gpt-5.6-sol',
        name: 'GPT-5.6 Sol',
        smarts: 5,
        speed: 3,
        context: '400K',
      },
      {
        id: 'gpt-5.6-terra',
        name: 'GPT-5.6 Terra',
        smarts: 4,
        speed: 4,
        context: '400K',
      },
    ],
  },
]

/** Every model, with its provider, in the providers' order. */
export const MODELS: Entry[] = PROVIDERS.flatMap((provider) =>
  provider.models.map((model) => ({ ...model, provider })),
)

export const DEFAULT_MODEL = 'opus-5.5'

/** The providers you can use: the agents you're signed in to (one whose sign-in hasn't been
    read yet counts: hidden, a slow read would empty the picker). Claude Code's until the
    host has said (every chat runs on it); with nothing signed in the picker says so. */
export function usable(agents: Agent[], known: boolean): Provider[] {
  if (!known) return PROVIDERS.filter((provider) => provider.id === 'claude')
  return PROVIDERS.filter((provider) => {
    const agent = agents.find((one) => one.id === provider.id)
    return (
      !!agent &&
      agent.installed !== false &&
      agent.accounts.some((account) => account.signedIn !== false)
    )
  })
}

/** A model by its id, or the default one. */
export function modelById(id: string): Entry {
  return MODELS.find((model) => model.id === id) ?? MODELS.find((m) => m.id === DEFAULT_MODEL)!
}

/** A model's version, for the effort's tab: "Opus 5.5" gives "5.5". */
export function versionOf(name: string) {
  return name.match(/\d+(?:\.\d+)?/)?.[0] ?? name
}

/** How many recent models the picker shows. */
const RECENT_MAX = 3
const RECENT_KEY = 'yolren.models.recent'

/** The models you picked lately, newest first (per origin, like the modules' order). */
export function loadRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    if (Array.isArray(saved)) {
      const known = saved.filter((id) => MODELS.some((model) => model.id === id))
      if (known.length) return known.slice(0, RECENT_MAX)
    }
  } catch {
    // Unreadable: start afresh.
  }
  return [DEFAULT_MODEL]
}

const PINNED_KEY = 'yolren.models.pinned'

/** The models you pinned, in the order you pinned them. */
export function loadPinned(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PINNED_KEY) ?? '[]')
    if (Array.isArray(saved)) return saved.filter((id) => MODELS.some((model) => model.id === id))
  } catch {
    // Unreadable: none pinned.
  }
  return []
}

/** Pins a model (at the end) or unpins it, and returns the new list. */
export function pinModel(id: string, on: boolean) {
  const rest = loadPinned().filter((other) => other !== id)
  const next = on ? [...rest, id] : rest
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(next))
  } catch {
    // Not saved: it's only a convenience.
  }
  return next
}

/** Puts a model at the front of the recent ones, and returns the new list. */
export function rememberModel(id: string) {
  const next = [id, ...loadRecent().filter((other) => other !== id)].slice(0, RECENT_MAX)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // Not saved: it's only a convenience.
  }
  return next
}
