import { z } from 'zod'
import type { LostBackground, ThreadBackground } from '@harness/contracts'
import { sliceCodeUnits } from './slice-code-units.js'

/** One piece of work that goes on outside its chat's turn. */
export type BackgroundWork = {
  id: string
  kind: 'agent' | 'command'
  /** That agent is a workflow. */
  workflow?: true
  /** What it is, in the agent's words. */
  description: string
  /** When it started, where the caller knows; otherwise when the ledger first heard of it. */
  startedAt?: number
}

/**
 * Where a chat's work runs: in its agent's own process, or as sub-agents this server runs. Work
 * of the second kind that a restart ends reaches the agent as an unread sub-agent report, so
 * the note about lost work leaves it out.
 */
export type BackgroundSource = 'process' | 'subagents'

/** Lost work: what it was, and whether the agent hears of it without the note. */
export type LostWork = { name: string; reported?: boolean }

type LedgerDeps = {
  read: () => string | undefined
  /** Keeps what cannot be written yet: an agent's session reports its work through here. */
  write: (value: string) => void
  /** Whether the chat still exists; a deleted one's work is dropped. */
  exists: (threadId: string) => boolean
  /** The chat's sub-agents that go on after this restart, by the names they were kept with. */
  goesOn?: (threadId: string) => readonly string[]
  /** What `running` or `lost` answers for a chat changed. */
  changed: (threadId: string) => void
  log: (line: string) => void
}

type Running = Omit<BackgroundWork, 'startedAt'> & { startedAt: number }

const NAME_MAX = 200
/** Names a client shows; the rest is a count. */
const NAMES_SHOWN = 5
/** Lost work kept per chat: past it, the oldest names go. */
const LOST_MAX = 100

const LostWorkSchema = z.object({ name: z.string(), reported: z.boolean().optional() })
const SavedSchema = z.record(
  z.string(),
  z.object({
    running: z.array(LostWorkSchema).optional(),
    lost: z.array(LostWorkSchema).optional(),
  }),
)

const nameOf = (description: string): string => {
  const line = description.replace(/\s+/g, ' ').trim()
  return line.length > NAME_MAX ? `${sliceCodeUnits(line, NAME_MAX - 1)}…` : line
}

const namesOf = (sources: ReadonlyMap<BackgroundSource, readonly Running[]>): LostWork[] =>
  [...sources].flatMap(([source, work]) =>
    work.map((one) => ({
      name: nameOf(one.description),
      ...(source === 'subagents' ? { reported: true } : {}),
    })),
  )

/**
 * The work every chat goes on with outside its turn, and what of it was lost. What runs is
 * kept in the store as it changes, so work that a quit or a crash ended is known as lost at
 * the next start: the agent is told with the chat's next prompt, and the chat says so before.
 */
export class BackgroundLedger {
  readonly #deps: LedgerDeps
  readonly #running = new Map<string, Map<BackgroundSource, Running[]>>()
  readonly #lost = new Map<string, readonly LostWork[]>()
  /** The answers, kept as the same objects until they change (the chat list compares them). */
  readonly #shown = new Map<string, ThreadBackground>()
  readonly #shownLost = new Map<string, LostBackground>()
  /** The chats whose agent's own work ended with the server that saved it, not one before. */
  readonly #endedAtStart = new Set<string>()
  #saved: string | undefined

  constructor(deps: LedgerDeps) {
    this.#deps = deps
    this.#saved = deps.read()
    if (this.#saved === undefined) return
    let stored: unknown
    try {
      stored = JSON.parse(this.#saved)
    } catch {
      stored = undefined
    }
    const parsed = SavedSchema.safeParse(stored)
    if (!parsed.success) {
      this.#deps.log('The saved background work could not be read; it starts empty.')
      return
    }
    const known: z.infer<typeof SavedSchema> = {}
    // Whatever ran when it was saved ended with the server that saved it, but for the
    // sub-agents that go on.
    for (const [threadId, { running = [], lost = [] }] of Object.entries(parsed.data)) {
      if (!this.#deps.exists(threadId)) continue
      const goesOn = running.some((one) => one.reported)
        ? (this.#deps.goesOn?.(threadId) ?? []).map(nameOf)
        : []
      const ended = running.filter(({ name, reported }) => {
        const at = reported ? goesOn.indexOf(name) : -1
        if (at !== -1) goesOn.splice(at, 1)
        return at === -1
      })
      if (ended.some((one) => !one.reported)) this.#endedAtStart.add(threadId)
      this.#setLost(
        threadId,
        [...lost, ...ended].map(({ name, reported }) => ({
          name,
          ...(reported ? { reported } : {}),
        })),
      )
      const still = running.filter((one) => !ended.includes(one))
      const gone = this.#lost.get(threadId)
      known[threadId] = {
        ...(still.length ? { running: still } : {}),
        ...(gone ? { lost: [...gone] } : {}),
      }
    }
    // Lost from here on, so that the next start does not take it for work this server ran.
    if (this.#endedAtStart.size) this.#write(JSON.stringify(known))
  }

  /** What a chat goes on with now; undefined for nothing. */
  running(threadId: string): ThreadBackground | undefined {
    return this.#shown.get(threadId)
  }

  /** What a chat lost and its agent has not heard of; undefined for nothing. */
  lost(threadId: string): LostBackground | undefined {
    return this.#shownLost.get(threadId)
  }

  /** The chats whose agent's own work was still running when the server before this one ended. */
  endedAtStart(): readonly string[] {
    return [...this.#endedAtStart]
  }

  /** Whether the chat's agent has not heard of all the work that ended with its process. */
  lostOfAgent(threadId: string): boolean {
    return this.#lost.get(threadId)?.some((one) => !one.reported) === true
  }

  /** All of a chat's work from one source, as it now runs; known work keeps its start. */
  set(threadId: string, source: BackgroundSource, work: readonly BackgroundWork[]): void {
    const sources = this.#running.get(threadId) ?? new Map<BackgroundSource, Running[]>()
    const was = sources.get(source) ?? []
    if (!was.length && !work.length) return
    const now = Date.now()
    const next = work.map((one) => ({
      id: one.id,
      kind: one.kind,
      ...(one.workflow ? { workflow: one.workflow } : {}),
      description: one.description,
      startedAt: one.startedAt ?? was.find((old) => old.id === one.id)?.startedAt ?? now,
    }))
    if (next.length) sources.set(source, next)
    else sources.delete(source)
    if (sources.size) this.#running.set(threadId, sources)
    else this.#running.delete(threadId)
    this.#save()
    this.#show(threadId)
  }

  /** Work of a chat's agent ended with its process, and no report of it will come. */
  lose(threadId: string, names: readonly string[]): void {
    if (!names.length) return
    this.#setLost(threadId, [
      ...(this.#lost.get(threadId) ?? []),
      ...names.map((name) => ({ name: nameOf(name) })),
    ])
    this.#save()
    this.#deps.changed(threadId)
  }

  /** Whether the chat's next prompt has lost work to settle. */
  hasLost(threadId: string): boolean {
    return this.#lost.has(threadId)
  }

  /** Hands over what a chat lost, for its next prompt; `giveBack` it when that is not sent. */
  takeLost(threadId: string): readonly LostWork[] | undefined {
    const lost = this.#lost.get(threadId)
    if (!lost) return undefined
    this.#setLost(threadId, [])
    this.#save()
    this.#deps.changed(threadId)
    return lost
  }

  giveBack(threadId: string, lost: readonly LostWork[]): void {
    this.#setLost(threadId, [...lost, ...(this.#lost.get(threadId) ?? [])])
    this.#save()
    this.#deps.changed(threadId)
  }

  /**
   * The server stops, and every agent with it: what runs is lost from here on. Nothing is
   * written, since the next start reads what was saved as running the same way.
   */
  end(): void {
    for (const [threadId, sources] of this.#running)
      this.#setLost(threadId, [...(this.#lost.get(threadId) ?? []), ...namesOf(sources)])
    this.#running.clear()
    this.#shown.clear()
  }

  /** The chat was deleted. */
  forget(threadId: string): void {
    const known = this.#running.delete(threadId)
    this.#shown.delete(threadId)
    this.#shownLost.delete(threadId)
    if (this.#lost.delete(threadId) || known) this.#save()
  }

  #setLost(threadId: string, lost: readonly LostWork[]): void {
    if (!lost.length) {
      this.#lost.delete(threadId)
      this.#shownLost.delete(threadId)
      return
    }
    const kept = lost.slice(-LOST_MAX)
    this.#lost.set(threadId, kept)
    this.#shownLost.set(threadId, {
      count: kept.length,
      names: kept.slice(0, NAMES_SHOWN).map((one) => one.name),
    })
  }

  #show(threadId: string): void {
    const work = [...(this.#running.get(threadId)?.values() ?? [])].flat()
    const was = this.#shown.get(threadId)
    if (!work.length) {
      if (this.#shown.delete(threadId)) this.#deps.changed(threadId)
      return
    }
    const commands = work.filter((one) => one.kind === 'command')
    const workflows = work.filter((one) => one.workflow).length
    const now: ThreadBackground = {
      agents: work.length - commands.length,
      ...(workflows ? { workflows } : {}),
      commands: commands.length,
      since: Math.min(...work.map((one) => one.startedAt)),
      ...(commands.length
        ? { newestCommandAt: Math.max(...commands.map((one) => one.startedAt)) }
        : {}),
    }
    if (
      was?.agents === now.agents &&
      was.workflows === now.workflows &&
      was.commands === now.commands &&
      was.since === now.since &&
      was.newestCommandAt === now.newestCommandAt
    )
      return
    this.#shown.set(threadId, now)
    this.#deps.changed(threadId)
  }

  /** Writes only what differs from the last write: a list told again costs no write. */
  #save(): void {
    const saved: z.infer<typeof SavedSchema> = {}
    for (const threadId of new Set([...this.#running.keys(), ...this.#lost.keys()])) {
      const running = namesOf(this.#running.get(threadId) ?? new Map())
      const lost = this.#lost.get(threadId)
      saved[threadId] = {
        ...(running.length ? { running } : {}),
        ...(lost ? { lost: [...lost] } : {}),
      }
    }
    this.#write(JSON.stringify(saved))
  }

  #write(value: string): void {
    if (value === (this.#saved ?? '{}')) return
    this.#deps.write(value)
    this.#saved = value
  }
}
