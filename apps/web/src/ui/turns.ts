import type { Item } from '@harness/contracts'
import type { TurnTiming } from '../thread-state.js'

export type { TurnTiming } from '../thread-state.js'

const EMPTY_TURN_TIMING: TurnTiming = {}
const projectionCache = new WeakMap<
  Item[],
  WeakMap<TurnTiming, { projection: ThreadProjection; activeTurnId: string | undefined }>
>()

/**
 * Turn boundaries within the flat item list.
 *
 * The thread stays one virtualised list — grouping into nested containers
 * would cost the flat index that virtualisation depends on. Instead we compute
 * where each turn starts and navigate by those indices.
 */

export type TurnMark = {
  turnId: string
  /** Index of the first item of the turn. */
  index: number
  /** How many items belong to it. */
  count: number
}

export type TurnActivityGroup = {
  /** Work updates and tool activity shown in one disclosure for a completed turn. */
  items: Item[]
  /** Flat-list index where Thread anchors this disclosure. */
  firstIndex: number
  lastIndex: number
  /** Total elapsed time for the completed turn. */
  elapsedMs: number
}

export type TurnPresentation = {
  /** One disclosure when complete; chronological batches while work is live. */
  activityGroups: TurnActivityGroup[]
  responseText: string
  firstResponseIndex: number | undefined
  finalAnswerIndex: number | undefined
  elapsedMs: number
  /** The current work interval restarts whenever the agent emits a message. */
  workStartedAt: number
  prompt: Item | undefined
  complete: boolean
  /** Turns carrying a design:* marker retain their phase labels alongside provider work. */
  design: boolean
  /** The user stopped the turn: it is settled like a finished one, with what it reached. */
  stopped: boolean
  /** The row a stopped turn's end marker follows: its answer, its work, or its prompt. */
  endIndex: number
  /** The last flat-list index that belongs to this turn. */
  lastIndex: number
}

export type ThreadProjection = {
  turns: TurnMark[]
  presentations: ReadonlyMap<string, TurnPresentation>
}

/** Activity groups are ordered, non-overlapping ranges. A binary lookup keeps
 *  each virtual row independent of how many tool batches came before it. */
export function activityGroupAt(
  groups: readonly TurnActivityGroup[],
  itemIndex: number,
): TurnActivityGroup | undefined {
  let low = 0
  let high = groups.length - 1
  while (low <= high) {
    const middle = (low + high) >>> 1
    const group = groups[middle]
    if (!group) return undefined
    if (itemIndex < group.firstIndex) high = middle - 1
    else if (itemIndex > group.lastIndex) low = middle + 1
    else return group
  }
  return undefined
}

/**
 * Retains transcript-wide layout metadata while only the live answer's text
 * changes. The reducer replaces exactly one item per event and preserves every
 * other item identity, so an unchanged penultimate item proves the normal
 * streamed-tail path without walking the transcript. A history replacement or
 * an out-of-order update misses that proof and takes the full, safe rebuild.
 */
export function createThreadProjector(): (
  items: Item[],
  turnTiming?: TurnTiming,
  activeTurnId?: string,
) => ThreadProjection {
  let previousItems: Item[] | undefined
  let previousTurnTiming: TurnTiming | undefined
  let previousActiveTurnId: string | undefined
  let previousProjection: ThreadProjection | undefined

  return (items, turnTiming = EMPTY_TURN_TIMING, activeTurnId) => {
    const sameInputs =
      previousProjection !== undefined &&
      turnTiming === previousTurnTiming &&
      activeTurnLayoutMatches(previousProjection, previousActiveTurnId, activeTurnId)

    if (items === previousItems && sameInputs && previousProjection) {
      previousActiveTurnId = activeTurnId
      return previousProjection
    }

    const cached = projectionCache.get(items)?.get(turnTiming)
    if (cached && activeTurnLayoutMatches(cached.projection, cached.activeTurnId, activeTurnId)) {
      previousItems = items
      previousTurnTiming = turnTiming
      previousActiveTurnId = activeTurnId
      previousProjection = cached.projection
      return cached.projection
    }

    if (
      previousItems &&
      previousProjection &&
      sameInputs &&
      isStartedAssistantTailTextUpdate(previousItems, items)
    ) {
      previousItems = items
      previousActiveTurnId = activeTurnId
      cacheThreadProjection(items, turnTiming, activeTurnId, previousProjection)
      return previousProjection
    }

    if (previousItems && previousProjection && sameInputs) {
      const tailStart = retainedTailStart(previousItems, items, previousProjection)
      if (tailStart !== undefined) {
        const tail = projectThreadRange(items, turnTiming, activeTurnId, tailStart)
        const presentations = new Map(previousProjection.presentations)
        for (const turn of previousProjection.turns) {
          if (turn.index >= tailStart) presentations.delete(turn.turnId)
        }
        for (const [turnId, presentation] of tail.presentations) {
          presentations.set(turnId, presentation)
        }
        previousItems = items
        previousActiveTurnId = activeTurnId
        previousProjection = {
          turns: [
            ...previousProjection.turns.filter((turn) => turn.index < tailStart),
            ...tail.turns,
          ],
          presentations,
        }
        cacheThreadProjection(items, turnTiming, activeTurnId, previousProjection)
        return previousProjection
      }
    }

    previousItems = items
    previousTurnTiming = turnTiming
    previousActiveTurnId = activeTurnId
    previousProjection = projectThreadItems(items, turnTiming, activeTurnId)
    cacheThreadProjection(items, turnTiming, activeTurnId, previousProjection)
    return previousProjection
  }
}

/**
 * Only the active turn's own presentation depends on which turn is active, so
 * an id that no projected turn carries, such as an optimistic send, changes
 * nothing.
 */
function activeTurnLayoutMatches(
  projection: ThreadProjection,
  previous: string | undefined,
  next: string | undefined,
): boolean {
  if (previous === next) return true
  const { presentations } = projection
  return (
    (previous === undefined || !presentations.has(previous)) &&
    (next === undefined || !presentations.has(next))
  )
}

function cacheThreadProjection(
  items: Item[],
  turnTiming: TurnTiming,
  activeTurnId: string | undefined,
  projection: ThreadProjection,
): void {
  let byTiming = projectionCache.get(items)
  if (!byTiming) {
    byTiming = new WeakMap()
    projectionCache.set(items, byTiming)
  }
  byTiming.set(turnTiming, { projection, activeTurnId })
}

export function projectThreadItems(
  items: Item[],
  turnTiming: TurnTiming = EMPTY_TURN_TIMING,
  activeTurnId?: string,
): ThreadProjection {
  return projectThreadRange(items, turnTiming, activeTurnId, 0)
}

function projectThreadRange(
  items: Item[],
  turnTiming: TurnTiming,
  activeTurnId: string | undefined,
  startIndex: number,
): ThreadProjection {
  const turns: TurnMark[] = []
  return {
    turns,
    presentations: presentTurnsRange(
      items,
      turnTiming,
      activeTurnId,
      startIndex,
      items.length,
      turns,
    ),
  }
}

/**
 * The compact, completed-turn view used by first-party agent apps.
 *
 * The provider may emit commentary before its final answer. Completed
 * commentary folds into the same disclosure as tool activity, while the final
 * answer stays readable. Live tool activity stays in chronological batches so
 * the current batch can update in place. Empty reasoning placeholders are
 * invisible and do not split a live batch. An explicit final-answer phase
 * wins; older unphased histories safely fall back to their last completed
 * assistant message.
 *
 * The active turn is never complete. Between two tool calls nothing is
 * running, and unphased narration would pass for the final answer until the
 * next call starts, folding the whole turn away and back.
 */
function presentTurnsRange(
  items: Item[],
  turnTiming: TurnTiming,
  activeTurnId: string | undefined,
  startIndex: number,
  endIndex: number,
  turns?: TurnMark[],
): ReadonlyMap<string, TurnPresentation> {
  const drafts = new Map<
    string,
    {
      activityGroups: Array<{
        entries: Array<{ item: Item; index: number }>
        lastIndex: number
        startedAt: number
        startsTurn: boolean
        completedAt?: number
      }>
      workEntries: Array<{ item: Item; index: number }>
      answers: Array<{ item: Item; index: number }>
      prompt?: Item
      promptIndex?: number
      firstResponseIndex?: number
      earliest: number
      latest: number
      latestOutputAt?: number
      latestAssistantOutputAt?: number
      hasRunningActivity: boolean
      activityCount: number
      onlyReasoning: boolean
      design: boolean
      /** Its output ended where the user stopped it, so unfinished text is what it said. */
      stopped: boolean
      lastIndex: number
      lastStackedIndex: number
    }
  >()

  for (let index = startIndex; index < endIndex; index += 1) {
    const item = items[index]!
    if (turns) {
      const turnId = normalizedTurnId(item, index)
      const last = turns.at(-1)
      if (last?.turnId === turnId) last.count += 1
      else turns.push({ turnId, index, count: 1 })
    }
    if (!item.turnId) continue

    let draft = drafts.get(item.turnId)
    if (!draft) {
      draft = {
        activityGroups: [],
        workEntries: [],
        answers: [],
        earliest: item.createdAt,
        latest: item.createdAt,
        hasRunningActivity: false,
        activityCount: 0,
        onlyReasoning: true,
        design: false,
        stopped: item.turnId !== activeTurnId && turnTiming[item.turnId]?.interrupted === true,
        lastIndex: index,
        lastStackedIndex: -1,
      }
      drafts.set(item.turnId, draft)
    }

    draft.earliest = Math.min(draft.earliest, item.createdAt)
    draft.latest = Math.max(draft.latest, item.createdAt)
    draft.lastIndex = index
    const designMarker = item.type === 'tool_call' && item.text?.startsWith('design:') === true
    draft.design ||= designMarker

    if ((item.type !== 'message' || item.role !== 'user') && !isBlankReasoning(item)) {
      draft.firstResponseIndex ??= index
    }

    if (isActivity(item)) {
      draft.activityCount += 1
      draft.onlyReasoning &&= item.type === 'reasoning'
      draft.hasRunningActivity ||= item.status === 'started'
    }

    if (designMarker) {
      // A design phase is a heading of its own: the provider work on either
      // side of it forms separate batches.
      const openGroup = draft.activityGroups.at(-1)
      if (openGroup && openGroup.completedAt === undefined) openGroup.completedAt = item.createdAt
    } else if (isStackedActivity(item)) {
      draft.workEntries.push({ item, index })
      draft.lastStackedIndex = index
      const lastGroup = draft.activityGroups.at(-1)
      if (lastGroup?.lastIndex === index - 1) {
        lastGroup.entries.push({ item, index })
        lastGroup.lastIndex = index
      } else {
        draft.activityGroups.push({
          entries: [{ item, index }],
          lastIndex: index,
          startedAt: draft.latestOutputAt ?? item.createdAt,
          startsTurn: draft.latestAssistantOutputAt === undefined,
        })
      }
    } else if (isBlankReasoning(item)) {
      // Empty provider reasoning has no readable transcript content. Keep an
      // open tool batch anchored in one place while the next command arrives,
      // and include the placeholder in its compacted flat-list range.
      const openGroup = draft.activityGroups.at(-1)
      if (openGroup && openGroup.completedAt === undefined) openGroup.lastIndex = index
    } else {
      const openGroup = draft.activityGroups.at(-1)
      if (openGroup && openGroup.completedAt === undefined) openGroup.completedAt = item.createdAt
      draft.latestOutputAt = item.createdAt

      if (item.type === 'reasoning') draft.workEntries.push({ item, index })
      if (item.type === 'message' && item.role === 'user' && !draft.prompt) {
        draft.prompt = item
        draft.promptIndex = index
      }
      if (item.type === 'message' && item.role === 'assistant') {
        draft.latestAssistantOutputAt = item.createdAt
        if (draft.stopped ? Boolean(item.text?.trim()) : item.status === 'completed') {
          draft.answers.push({ item, index })
          if (item.text?.trim()) draft.workEntries.push({ item, index })
        }
      }
    }
  }

  const presentations = new Map<string, TurnPresentation>()
  for (const [turnId, draft] of drafts) {
    // A stopped turn's answer is the text it was writing when it stopped, not
    // narration from before a tool call that came after it.
    const answers = draft.stopped
      ? draft.answers.filter(({ index }) => index > draft.lastStackedIndex)
      : draft.answers
    const finalAnswer =
      answers.findLast(({ item }) => item.phase === 'final_answer') ??
      answers.findLast(({ item }) => isLegacyFinalAnswer(item))
    const timing = turnTiming[turnId]
    const elapsedMs =
      timing?.startedAt !== undefined && timing.completedAt !== undefined
        ? Math.max(0, timing.completedAt - timing.startedAt)
        : Math.max(0, draft.latest - draft.earliest)
    // Work the stop cut short never finishes, so a stopped turn settles as it is.
    const complete =
      turnId !== activeTurnId &&
      (draft.stopped ||
        (!draft.hasRunningActivity &&
          (finalAnswer !== undefined || (draft.activityCount > 1 && draft.onlyReasoning))))
    const liveActivityGroups = draft.activityGroups.map(
      ({ entries, lastIndex, startedAt, startsTurn, completedAt }) => ({
        items: entries.map(({ item }) => item),
        firstIndex: entries[0]!.index,
        lastIndex,
        elapsedMs: Math.max(
          0,
          (completedAt ?? timing?.completedAt ?? draft.latest) -
            (startsTurn ? (timing?.startedAt ?? startedAt) : startedAt),
        ),
      }),
    )
    const completedWork = draft.workEntries.filter(({ index }) => index !== finalAnswer?.index)
    // A design turn keeps its phases and notes in view, so its work stays in
    // chronological batches instead of folding into one summary.
    const activityGroups =
      complete && !draft.design && completedWork.length > 0
        ? [
            {
              items: completedWork.map(({ item }) => item),
              firstIndex: completedWork[0]!.index,
              lastIndex: completedWork.at(-1)!.index,
              elapsedMs,
            },
          ]
        : liveActivityGroups

    presentations.set(turnId, {
      activityGroups,
      responseText: finalAnswer?.item.text ?? '',
      firstResponseIndex: draft.firstResponseIndex,
      finalAnswerIndex: finalAnswer?.index,
      elapsedMs,
      workStartedAt: draft.latestAssistantOutputAt ?? timing?.startedAt ?? draft.earliest,
      prompt: draft.prompt,
      complete,
      design: draft.design,
      stopped: draft.stopped,
      endIndex:
        finalAnswer?.index ??
        activityGroups.at(-1)?.firstIndex ??
        draft.promptIndex ??
        draft.lastIndex,
      lastIndex: draft.lastIndex,
    })
  }
  return presentations
}

function retainedTailStart(
  previous: Item[],
  next: Item[],
  projection: ThreadProjection,
): number | undefined {
  if (next.length === 0) return undefined
  if (next.length !== previous.length && next.length !== previous.length + 1) return undefined
  // The first row that is not the object it was. Every row before it keeps
  // its projection; comparing identities costs little next to projecting it.
  let first = 0
  while (first < previous.length && previous[first] === next[first]) first += 1
  if (first === next.length) return undefined
  const lastTurn = projection.turns.at(-1)

  if (first === previous.length) {
    const appended = next[first]!
    const start = lastTurn?.turnId === normalizedTurnId(appended, first) ? lastTurn.index : first
    return turnStartAcrossEchoes(previous, projection.turns, appended.turnId, start)
  }

  // A row of the last turn changed, and a row may follow it: one of parallel
  // tool calls completing, or a streamed row settling as the next one arrives.
  // A change in an earlier turn projects everything again.
  const start = lastTurn?.index ?? 0
  if (first < start) return undefined
  return turnStartAcrossEchoes(previous, projection.turns, next.at(-1)!.turnId, start)
}

/**
 * A prompt steered into a running turn shows as a local echo, without a turn
 * id, until the server confirms it, so it can split that turn's rows into two
 * boundaries. The changed tail is then projected from the turn's first row: a
 * presentation built only from the rows after the echo would lose the turn's
 * first response and its earlier work. Walks back over a mark or two.
 */
function turnStartAcrossEchoes(
  previous: readonly Item[],
  turns: readonly TurnMark[],
  turnId: string,
  start: number,
): number {
  if (turnId === '') return start
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]!
    if (turn.index >= start) continue
    if (turn.turnId === turnId) start = turn.index
    else if (previous[turn.index]?.turnId !== '') break
  }
  return start
}

function normalizedTurnId(item: Item, index: number): string {
  return item.turnId === '' ? `local:${index}` : item.turnId
}

function isLegacyFinalAnswer(item: Item): boolean {
  // Design progress notes predate structured assistant phases. They are
  // narration, not terminal answers, so old saved threads must not give each
  // note its own response actions. Terminal Design messages use another id.
  return item.phase === undefined && !item.id.startsWith('design-note-')
}

function isStartedAssistantTailTextUpdate(previous: Item[], next: Item[]): boolean {
  if (previous.length === 0 || previous.length !== next.length) return false

  const index = next.length - 1
  if (index > 0 && previous[index - 1] !== next[index - 1]) return false

  const before = previous[index]
  const after = next[index]
  return (
    before !== after &&
    before?.type === 'message' &&
    before.role === 'assistant' &&
    before.status === 'started' &&
    after?.type === before.type &&
    after.role === before.role &&
    after.phase === before.phase &&
    after.status === before.status &&
    after.id === before.id &&
    after.turnId === before.turnId &&
    after.createdAt === before.createdAt &&
    after.command === before.command &&
    after.exitCode === before.exitCode &&
    after.durationMs === before.durationMs &&
    after.path === before.path &&
    after.linesAdded === before.linesAdded &&
    after.linesRemoved === before.linesRemoved &&
    after.text !== before.text
  )
}

function isActivity(item: Item): boolean {
  return item.type !== 'message' && item.type !== 'error' && item.type !== 'notice'
}

export function isStackedActivity(item: Item): boolean {
  return (
    item.type === 'command' ||
    item.type === 'file_change' ||
    item.type === 'tool_call' ||
    item.type === 'plan'
  )
}

export function isBlankReasoning(item: Item): boolean {
  return item.type === 'reasoning' && !item.text?.trim()
}

/**
 * The index of a prompt the user steered into the running turn that the agent
 * has not answered yet: the transcript ends on that prompt, after the turn's
 * first response. Empty reasoning does not count as an answer because it shows
 * nothing. Before the first response the working rail already sits under the
 * last prompt, so there is nothing to mark.
 *
 * Walks back from the end only past empty reasoning rows, so it costs a step
 * or two per structural update and nothing per streamed delta.
 */
export function pendingSteerIndex(
  items: readonly Item[],
  firstResponseIndex: number,
): number | undefined {
  for (let index = items.length - 1; index > firstResponseIndex; index -= 1) {
    const item = items[index]
    if (!item) return undefined
    if (isBlankReasoning(item)) continue
    return item.type === 'message' && item.role === 'user' ? index : undefined
  }
  return undefined
}

/**
 * The turn to jump to from the current scroll position.
 *
 * Going back from inside a turn returns to that turn's own start first, which
 * is what "previous" means while reading — one press should not skip the thing
 * you are looking at.
 */
export function neighbourTurn(
  turns: TurnMark[],
  currentIndex: number,
  direction: 'prev' | 'next',
): number | undefined {
  if (turns.length === 0) return undefined

  let low = 0
  let high = turns.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (turns[middle]!.index < currentIndex) low = middle + 1
    else high = middle
  }

  if (direction === 'prev') return turns[low - 1]?.index
  const next = turns[low]
  return next?.index === currentIndex ? turns[low + 1]?.index : next?.index
}
