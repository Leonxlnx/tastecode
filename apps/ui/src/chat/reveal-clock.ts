/**
 * TasteCode's: the reveal clock of the classic interface (apps/web, v0.5.1), for the text rows of
 * this one (smooth.tsx). Streamed text is laid out as soon as it arrives and shown a little later,
 * one character at a time.
 *
 * Providers deliver text in bursts: several words, then nothing for 50-150 ms.
 * Appending each burst as it lands makes a reply grow in jerks; stepping it
 * out a word at a time made it grow in word-sized hops, and a partial word
 * appended at a line end jumped to the next line once the rest arrived. Here
 * the page always holds everything that has arrived, so line breaks are final
 * the moment text lands, and a CSS Custom Highlight (`yl-veil`) paints the
 * part the reader has not been shown yet in transparent ink. Every frame the
 * clock moves the veil's start forward by a fractional number of characters.
 * The speed follows how fast text arrives and how much is waiting, so the
 * edge moves on every frame at an even pace, about 100-180 ms behind the
 * provider.
 *
 * Per frame and live message: a few multiplications, a TreeWalker step over a
 * handful of characters and a new StaticRange for each highlight whose
 * boundaries moved. No DOM mutation, no layout read.
 */

/** The veil aims to trail arrival by at least this much, so a burst never shows at once. */
const LAG_MIN_MS = 100
/** And by at most about this much: Leon's cap on how late text may appear. */
const LAG_MAX_MS = 180
/**
 * Text that is due is reached within this. Long enough that text running
 * late (after a stalled frame, or a burst bigger than the pace expected) is
 * caught up over a few frames instead of in one jump, which would also empty
 * the backlog and stall the edge until the next burst.
 */
const CATCH_UP_MS = 80
/** How quickly the arrival-rate estimate follows the provider. */
const ARRIVAL_TAU_MS = 350
/** Longer silences count as a pause, not as a slow provider. */
const ARRIVAL_SPAN_MAX_MS = 120
/** chars/ms; a pasted log must not convince the clock that every later word is a flood. */
const ARRIVAL_RATE_MAX = 2
const INITIAL_ARRIVAL_RATE = 0.25
/** How long a long gap between arrivals keeps the lag wide. */
const GAP_DECAY_MS = 1200
/**
 * How hard the reveal speed leans on a backlog above or below its target.
 * At 1 the speed falls in proportion as the backlog runs low, down to
 * BACKLOG_FLOOR of the arrival rate, so the edge slows instead of running
 * dry between bursts.
 */
const BACKLOG_GAIN = 1
const BACKLOG_FLOOR = 0.1
/**
 * How quickly the reveal speed follows its target; it never changes in a
 * step. It speeds up faster than it slows down, so a backlog building up is
 * met before the lag cap has to force it.
 */
const REVEAL_UP_TAU_MS = 70
const REVEAL_DOWN_TAU_MS = 140
/** After this much silence beyond the lag the provider has paused: the rest drains. */
const QUIET_MS = 120
const DRAIN_MS = 150
/** chars/ms; nothing that is waiting crawls slower than this. */
const FLOOR_RATE = 0.04
/** A backlog beyond both of these is not reading material; it jumps close to the end. */
const SNAP_MIN_CHARS = 4000
const SNAP_MS = 1500
/**
 * The longest frame step integrated at once. Time lost to a stalled main
 * thread beyond it is not made up in one leap: the lag absorbs it, and the
 * deadlines catch up over the next frames.
 */
const MAX_FRAME_MS = 25
/** Assumed length of the first frame after the clock wakes. */
const FIRST_FRAME_MS = 16
/** A finished reply drains on frames; without frames (a hidden window) it shows at once. */
const FINISH_FALLBACK_MS = 1000

/**
 * The soft leading edge: freshly shown characters fade in through three
 * steps over about this many characters at the current speed...
 */
const RAMP_CHARACTERS = 12
/** ...but never quicker or slower than these, and re-timed at most this often. */
const RAMP_MIN_MS = 30
const RAMP_MAX_MS = 110
const RAMP_RETIME_MS = 250
/**
 * And never wider than this, so text that catches up quickly (after a
 * stalled frame) still fades in at a compact edge instead of a long wash.
 */
const RAMP_MAX_CHARACTERS = 18

/** Two frames of a running clock this far apart: the window stopped drawing in between (a
    blocked main thread, a window the system stopped drawing). */
export const STALL_MS = 1000
/** How long after a stall text that arrives is shown at once, and the follower jumps. */
export const AFTER_STALL_MS = 300

/**
 * When the clock last came back from a stall (performance.now time). For AFTER_STALL_MS after
 * it, what has arrived shows at once (the text that piled up while nothing was drawn, often
 * hundreds of pixels), and the follower (follow.ts) goes straight to the end: revealing and
 * gliding to it at the usual pace left a blank stretch, then the newest line under the chat box,
 * for many frames. Nothing moved on screen meanwhile, so there is no motion for a jump to break.
 */
export const stalls = { at: Number.NEGATIVE_INFINITY }

export const REVEAL_VEIL = 'yl-veil'
/** The fade bands behind the edge, nearest first. */
export const REVEAL_FRESH = ['yl-fresh-1', 'yl-fresh-2', 'yl-fresh-3'] as const
/** Marks a held box; see RevealCursor.holdBox. */
export const REVEAL_PENDING_ATTRIBUTE = 'data-reveal-pending'

/** Text inside these is chrome, not reply text: the reveal steps over it. A formula's MathML
    is for screen readers and never painted. A drawn diagram's labels are part of its picture:
    counted as arriving text, the thousands of them sent the reveal racing past the text under
    the diagram, ahead of the chat that follows it. A table's Copy stands after its last row: the
    reveal waited behind it, so every row that came after was before it, showed at once, and was
    missing from the count (shown words were hidden again once the place was looked for anew). */
const LABEL_SELECTOR = '.f-code-bar, .katex-mathml, .f-mermaid__view, .yl-md__sheet-end'

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/**
 * How many characters of a growing text are shown at a given moment. Pure
 * bookkeeping; the cursor below maps the count onto the DOM.
 */
class RevealPace {
  /** Characters that have arrived. */
  total = 0
  /** Characters shown, fractional. */
  shown = 0
  private revealRate = 0
  private arrivalRate = INITIAL_ARRIVAL_RATE
  private gapPeak = 0
  private lastGrowth: number | undefined
  private lastActivity = -Infinity
  /** [time, total] at each growth not shown yet, oldest first. */
  private arrivals: Array<[number, number]> = []

  /**
   * `characters` arrived at `at`. Zero still counts as provider activity: the
   * parser is holding back markup (a table row until its line ends), so more
   * text is on its way and the backlog should not be drained as if it had
   * paused.
   */
  arrive(characters: number, at: number): void {
    this.lastActivity = at
    if (characters <= 0) return
    const gap = this.lastGrowth === undefined ? FIRST_FRAME_MS : Math.max(at - this.lastGrowth, 8)
    const span = Math.min(gap, ARRIVAL_SPAN_MAX_MS)
    const instant = Math.min(characters / span, ARRIVAL_RATE_MAX)
    this.arrivalRate += (instant - this.arrivalRate) * (1 - Math.exp(-span / ARRIVAL_TAU_MS))
    this.gapPeak = Math.max(Math.min(gap, LAG_MAX_MS), this.gapPeak * Math.exp(-gap / GAP_DECAY_MS))
    this.lastGrowth = at
    this.total += characters
    this.arrivals.push([at, this.total])
  }

  /** chars/ms */
  get speed(): number {
    return this.revealRate
  }

  /** `characters` fewer than counted (Markdown that closed, a bold's stars): no backlog that
      isn't there. */
  shrink(characters: number): void {
    this.total = Math.max(this.shown, this.total - characters)
    for (const arrival of this.arrivals) arrival[1] = Math.min(arrival[1], this.total)
  }

  /** Counts `total` characters, all of them shown. */
  settle(total: number): void {
    this.total = total
    this.shown = total
    this.arrivals.length = 0
  }

  /** One frame of `dt` ms ending at `now`. */
  step(now: number, dt: number, finishing: boolean): number {
    const backlog = this.total - this.shown
    const lag = clamp(1.3 * this.gapPeak, LAG_MIN_MS, LAG_MAX_MS)
    const target = Math.max(4, this.arrivalRate * lag)
    let desired =
      this.arrivalRate * clamp(1 + (BACKLOG_GAIN * (backlog - target)) / target, BACKLOG_FLOOR, 4)
    if (finishing || now - this.lastActivity > lag + QUIET_MS) {
      desired = Math.max(desired, backlog / DRAIN_MS)
    }
    if (backlog > 0) desired = Math.max(desired, FLOOR_RATE)
    const tau = desired > this.revealRate ? REVEAL_UP_TAU_MS : REVEAL_DOWN_TAU_MS
    this.revealRate += (desired - this.revealRate) * (1 - Math.exp(-dt / tau))
    // Each arrival is due LAG_MAX_MS after it landed. The speed is never
    // below what meets the closest deadline: an isolated burst then shows at
    // an even pace that ends on time, instead of easing in and being forced
    // through at the end. Past due, the rest comes within CATCH_UP_MS.
    const arrivals = this.arrivals
    let passed = 0
    while (passed < arrivals.length && arrivals[passed]![1] <= this.shown) passed += 1
    if (passed > 0) arrivals.splice(0, passed)
    for (const [at, total] of arrivals) {
      const left = Math.max(at + LAG_MAX_MS - now, CATCH_UP_MS)
      this.revealRate = Math.max(this.revealRate, (total - this.shown) / left)
    }
    if (backlog > Math.max(SNAP_MIN_CHARS, this.arrivalRate * SNAP_MS)) {
      this.shown = this.total - this.arrivalRate * LAG_MAX_MS
    }
    this.shown = Math.min(this.total, this.shown + this.revealRate * dt)
    return this.shown
  }
}

/** The part of the Custom Highlight API the clock uses. */
export interface RevealHighlight {
  add(range: AbstractRange): unknown
  delete(range: AbstractRange): unknown
}

/** Everything the clock touches outside the DOM tree it reveals; tests drive a fake one. */
export interface RevealEnvironment {
  now(): number
  requestFrame(callback: (now: number) => void): number
  cancelFrame(handle: number): void
  setTimer(callback: () => void, ms: number): number
  clearTimer(handle: number): void
  /** The registered highlight of that name, or undefined where the API is missing. */
  highlight(name: string): RevealHighlight | undefined
  createRange(init: StaticRangeInit): AbstractRange
  /** False under prefers-reduced-motion and in a hidden document. */
  motionAllowed(): boolean
  /** Calls `listener` whenever motionAllowed() may have changed. */
  onMotionChange(listener: () => void): void
}

export interface RevealOptions {
  /** Called once, after finish(), when everything is shown. */
  onDrained?: () => void
}

export interface RevealCursor {
  /**
   * `characters` more text was appended at the end of the root. Called after
   * every live update, with 0 when the provider only sent held-back markup, and
   * with less than 0 when the root's text got shorter (Markdown that closed).
   */
  appended(characters: number): void
  /**
   * The root's DOM changed without new text at its end (a code block painted, Markdown drawn
   * again): positions that lost their place find it again, and the veil follows.
   */
  changed(): void
  /** Shows everything the root holds now, at once (an initial or replaced document). */
  reset(): void
  /** No more text will arrive: the rest drains quickly, then onDrained is called once. */
  finish(): void
  dispose(): void
  /**
   * An element whose own box (an inline code chip's background) should
   * appear only once the reveal reaches its text, instead of ahead of it. It
   * carries REVEAL_PENDING_ATTRIBUTE until then.
   */
  holdBox(element: Element): void
  /**
   * True while the root's text nodes must stay where they are: the cursor
   * holds a position inside them. False where nothing is ever veiled.
   */
  readonly tracking: boolean
}

export interface RevealClock {
  attach(root: HTMLElement, options?: RevealOptions): RevealCursor
  /** Whether a live reply is revealed at all right now (API present, motion allowed). */
  enabled(): boolean
}

/** What the walks below are shown: text, and elements only so a label can be passed over. */
const SHOW = NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT

/** Text nodes, past the code blocks' labels: a label's element is skipped whole, so no text
    node looks up its ancestors (a long code block has thousands, counted on every batch). */
const SKIP_LABELS: NodeFilter = {
  acceptNode: (node) =>
    node.nodeType === Node.TEXT_NODE
      ? NodeFilter.FILTER_ACCEPT
      : (node as Element).matches(LABEL_SELECTOR)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP,
}

/** The characters of a root's text a reader is shown (not the code blocks' labels): what
    `appended` counts. */
export function textLength(root: HTMLElement): number {
  if (root.closest(LABEL_SELECTOR)) return 0
  // The browser's own count of all its text, less the labels': the same sum as a walk over the
  // text nodes SKIP_LABELS accepts, with no script run per node (a painted code block has
  // thousands, and is counted again with every batch of text).
  let count = root.textContent.length
  let last: Element | null = null
  for (const label of root.querySelectorAll(LABEL_SELECTOR)) {
    // A label inside a label is already taken off with the outer one.
    if (last?.contains(label)) continue
    count -= label.textContent.length
    last = label
  }
  return count
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/** A forward-only position in a root's text: `count` characters in, at (node, offset). */
class TextPosition {
  node: Text | null = null
  offset = 0
  count = 0
  private readonly walker: TreeWalker

  constructor(
    private readonly root: HTMLElement,
    /** Called for each text node the position moves into. */
    private readonly onEnter?: (node: Text) => void,
  ) {
    this.walker = root.ownerDocument.createTreeWalker(root, SHOW, SKIP_LABELS)
  }

  /** Moves forward to `target` characters, as far as the DOM goes. */
  seek(target: number): void {
    let node = this.node
    let offset = this.offset
    let count = this.count
    while (count < target) {
      if (node && offset < node.length) {
        const step = Math.min(node.length - offset, target - count)
        offset += step
        count += step
        // Never between the halves of a surrogate pair.
        if (offset < node.length && isHighSurrogate(node.data.charCodeAt(offset - 1))) {
          offset += 1
          count += 1
        }
        continue
      }
      const next = this.walker.nextNode() as Text | null
      if (!next) break
      node = next
      offset = 0
      this.onEnter?.(next)
    }
    this.node = node
    this.offset = offset
    this.count = count
  }

  rewind(): void {
    this.walker.currentNode = this.root
    this.node = null
    this.offset = 0
    this.count = 0
  }

  /** Whether the node it stands in has left the root or got shorter than its offset (React
      drew that part again, or changed its text in place). */
  get lost(): boolean {
    return this.node !== null && (!this.root.contains(this.node) || this.offset > this.node.length)
  }

  /**
   * Finds its place again by its count. It goes down from the root and passes whole elements
   * by their length, which the browser counts (a walk from the root's start, over every text
   * node of a long code block in script, ran on every batch of text that block got: React
   * draws its last lines again each time).
   */
  refind(): void {
    const target = this.count
    this.rewind()
    let count = 0
    let parent: Node = this.root
    for (;;) {
      let into: Node | null = null
      for (let child = parent.firstChild; child; child = child.nextSibling) {
        const length =
          child.nodeType === Node.TEXT_NODE
            ? (child as Text).length
            : child.nodeType === Node.ELEMENT_NODE && !(child as Element).matches(LABEL_SELECTOR)
              ? textLength(child as HTMLElement)
              : 0
        if (length > 0 && count + length >= target) {
          into = child
          break
        }
        count += length
      }
      if (!into || target === 0) break
      if (into.nodeType === Node.TEXT_NODE) {
        this.walker.currentNode = into
        this.node = into as Text
        this.offset = 0
        this.count = count
        this.onEnter?.(into as Text)
        break
      }
      parent = into
    }
    // From where it got (the text node holding the place, or the root's start), the rest.
    this.seek(target)
  }

  /** Finds its place again by its count, going on from `from` (in the same root, already
      found again): the place a walk from the start finds. False, and not moved, when `from`
      is past it. */
  refindFrom(from: TextPosition): boolean {
    const count = this.count
    if (from.count > count) return false
    this.walker.currentNode = from.node ?? this.root
    this.node = from.node
    this.offset = from.offset
    this.count = from.count
    this.seek(count)
    return true
  }

  /** A range boundary here. */
  get container(): Node {
    return this.node ?? this.root
  }

  get boundary(): number {
    return this.node ? this.offset : 0
  }
}

interface ClockInternals {
  env: RevealEnvironment
  veil: RevealHighlight
  /** Nearest the edge first. */
  fresh: readonly [RevealHighlight, RevealHighlight, RevealHighlight]
  wake(cursor: Cursor): void
  forget(cursor: Cursor): void
}

/**
 * The one range a cursor keeps in a highlight. A range is replaced only when
 * one of its boundaries moved: each replacement costs a new StaticRange, two
 * highlight updates and later garbage, and makes the browser rebuild every
 * highlight's markers and repaint the text under them. Text that lands inside
 * an unchanged range needs nothing from here: the browser marks highlights
 * again after every DOM change.
 */
class HighlightSlot {
  private range: AbstractRange | undefined
  private startContainer: Node | undefined
  private startOffset = 0
  private endContainer: Node | undefined
  private endOffset = 0

  constructor(
    private readonly env: RevealEnvironment,
    private readonly highlight: RevealHighlight,
  ) {}

  show(startContainer: Node, startOffset: number, endContainer: Node, endOffset: number): void {
    if (
      this.range &&
      this.startContainer === startContainer &&
      this.startOffset === startOffset &&
      this.endContainer === endContainer &&
      this.endOffset === endOffset
    ) {
      return
    }
    const previous = this.range
    this.range = this.env.createRange({ startContainer, startOffset, endContainer, endOffset })
    this.startContainer = startContainer
    this.startOffset = startOffset
    this.endContainer = endContainer
    this.endOffset = endOffset
    if (previous) this.highlight.delete(previous)
    this.highlight.add(this.range)
  }

  clear(): void {
    if (!this.range) return
    this.highlight.delete(this.range)
    this.range = undefined
    this.startContainer = undefined
    this.endContainer = undefined
  }
}

class Cursor implements RevealCursor {
  readonly tracking = true
  private readonly pace = new RevealPace()
  /** The first hidden character. */
  private readonly edge: TextPosition
  /**
   * Where the fade bands behind the edge start, nearest first: where the
   * edge was a third, two thirds and all of the ramp time ago.
   */
  private readonly trail: readonly [TextPosition, TextPosition, TextPosition]
  private readonly veil: HighlightSlot
  /** The fade bands' ranges, nearest the edge first. */
  private readonly bands: readonly [HighlightSlot, HighlightSlot, HighlightSlot]
  /** Recent frames: when, and how many characters the edge had passed. */
  private readonly times: number[] = []
  private readonly counts: number[] = []
  /** Boxes waiting for the edge; see holdBox. */
  private readonly held = new Set<Element>()
  private rampMs = RAMP_MAX_MS
  private rampSetAt = -Infinity
  private lastTick: number | undefined
  private finishing = false
  private drained = false
  private disposed = false
  private fallback: number | undefined

  constructor(
    private readonly clock: ClockInternals,
    private readonly root: HTMLElement,
    private readonly onDrained: (() => void) | undefined,
  ) {
    this.edge = new TextPosition(root, (node) => this.enter(node))
    this.trail = [new TextPosition(root), new TextPosition(root), new TextPosition(root)]
    const { env, veil, fresh } = clock
    this.veil = new HighlightSlot(env, veil)
    this.bands = [
      new HighlightSlot(env, fresh[0]),
      new HighlightSlot(env, fresh[1]),
      new HighlightSlot(env, fresh[2]),
    ]
  }

  appended(characters: number): void {
    if (this.disposed) return
    this.refind()
    if (characters < 0) this.pace.shrink(-characters)
    const now = this.clock.env.now()
    this.pace.arrive(Math.max(0, characters), now)
    if (!this.clock.env.motionAllowed() || now - stalls.at < AFTER_STALL_MS) {
      this.showAll()
      return
    }
    // The veil ends where the root ended. A new block appended to the root
    // lies past it and would show for a frame, so the veil moves its end
    // before the browser paints; a first character after everything was
    // shown needs a veil again. Text that lands inside an existing block is
    // already covered, and nothing is replaced for it.
    this.paint()
    if (this.edge.count < this.pace.total) this.clock.wake(this)
  }

  changed(): void {
    if (this.disposed) return
    this.refind()
    this.paint()
  }

  /**
   * The interface draws a reply with React, which replaces a text node when the Markdown
   * around it changes (a closed bold, a paragraph that became a list, a painted code block)
   * or changes its text in place: positions that lost their place find it again by count.
   */
  private refind(): void {
    if (this.edge.lost || this.trail.some((position) => position.lost)) {
      // One walk from the root's start, not four (a painted code block has thousands of text
      // nodes): the band starts, farthest first, then the edge, each going on from the one
      // before. While boxes wait for the edge, it walks from the start: it lets go of those
      // it passes.
      const [nearest, middle, farthest] = this.trail
      farthest.refind()
      if (!middle.refindFrom(farthest)) middle.refind()
      if (!nearest.refindFrom(middle)) nearest.refind()
      if (this.held.size > 0 || !this.edge.refindFrom(nearest)) this.edge.refind()
    }
  }

  reset(): void {
    if (this.disposed) return
    this.edge.rewind()
    for (const position of this.trail) position.rewind()
    this.showAll()
  }

  finish(): void {
    if (this.disposed || this.finishing) return
    this.finishing = true
    if (!this.clock.env.motionAllowed() || !this.moving()) {
      this.showAll()
      this.drain()
      return
    }
    this.clock.wake(this)
    this.fallback = this.clock.env.setTimer(() => {
      this.fallback = undefined
      this.revealNow()
    }, FINISH_FALLBACK_MS)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.fallback !== undefined) this.clock.env.clearTimer(this.fallback)
    this.veil.clear()
    this.releaseBoxes()
    for (const band of this.bands) band.clear()
    this.clock.forget(this)
  }

  holdBox(element: Element): void {
    if (this.disposed || !this.clock.env.motionAllowed()) return
    // Not a box whose text the edge has already reached (React may draw one again behind it).
    const edge = this.edge.node
    if (
      edge &&
      (element.contains(edge) ||
        element.compareDocumentPosition(edge) & Node.DOCUMENT_POSITION_FOLLOWING)
    )
      return
    element.setAttribute(REVEAL_PENDING_ATTRIBUTE, '')
    this.held.add(element)
  }

  /** The edge reached `node`: the boxes around it show. */
  private enter(node: Text): void {
    if (this.held.size === 0) return
    for (let element = node.parentElement; element && element !== this.root;) {
      if (this.held.delete(element)) element.removeAttribute(REVEAL_PENDING_ATTRIBUTE)
      element = element.parentElement
    }
  }

  private releaseBoxes(): void {
    for (const element of this.held) element.removeAttribute(REVEAL_PENDING_ATTRIBUTE)
    this.held.clear()
  }

  /** Shows everything at once; a finished reply has drained. */
  revealNow(): void {
    this.showAll()
    if (this.finishing) this.drain()
  }

  /** Everything in the DOM counts as shown, from now on. */
  private showAll(): void {
    if (this.disposed) return
    this.edge.seek(Number.POSITIVE_INFINITY)
    this.releaseBoxes()
    for (const position of this.trail) position.seek(this.edge.count)
    this.pace.settle(this.edge.count)
    this.lastTick = undefined
    this.times.length = 0
    this.counts.length = 0
    this.paint()
  }

  private positionSum(): number {
    return this.edge.count + this.trail[0].count + this.trail[1].count + this.trail[2].count
  }

  /** Characters still hidden, or still fading in. */
  private moving(): boolean {
    return this.edge.count < this.pace.total || this.trail[2].count < this.edge.count
  }

  /** One frame; returns whether the cursor needs another one. */
  step(now: number): boolean {
    if (this.disposed) return false
    const dt =
      this.lastTick === undefined ? FIRST_FRAME_MS : clamp(now - this.lastTick, 1, MAX_FRAME_MS)
    this.lastTick = now
    // Where the edge stood a frame ago, so the first characters fade too.
    if (this.times.length === 0) this.record(now - dt)
    // Positions only move forward, so an unchanged sum means nothing moved.
    const before = this.positionSum()
    let changed = false
    const target = Math.floor(this.pace.step(now, dt, this.finishing) + 1e-6)
    if (target > this.edge.count) {
      this.edge.seek(target)
      // Fewer characters in the DOM than were counted: what is there is all.
      if (this.edge.count < target) {
        this.pace.settle(this.edge.count)
        changed = true
      }
    }
    this.record(now)
    this.follow(now)
    if (changed || this.positionSum() !== before) this.paint()
    if (this.moving()) return true
    this.lastTick = undefined
    this.times.length = 0
    this.counts.length = 0
    if (this.finishing) this.drain()
    return false
  }

  private record(at: number): void {
    this.times.push(at)
    this.counts.push(this.edge.count)
    // Keep what the ramp can still ask about.
    let stale = 0
    while (stale + 2 < this.times.length && this.times[stale + 1]! <= at - RAMP_MAX_MS) stale += 1
    if (stale > 0) {
      this.times.splice(0, stale)
      this.counts.splice(0, stale)
    }
  }

  /** How many characters the edge had passed at `at`, between frames linearly. */
  private countAt(at: number): number {
    const times = this.times
    const counts = this.counts
    if (at <= times[0]!) return counts[0]!
    for (let index = times.length - 1; index > 0; index -= 1) {
      const before = times[index - 1]!
      if (at < before) continue
      const after = times[index]!
      if (at >= after) return counts[index]!
      const share = (at - before) / (after - before)
      return counts[index - 1]! + (counts[index]! - counts[index - 1]!) * share
    }
    return counts[0]!
  }

  /** Moves the band starts up behind the edge. */
  private follow(now: number): void {
    // The ramp spans about RAMP_CHARACTERS at the current speed, re-timed at
    // most every RAMP_RETIME_MS so its width does not flicker.
    if (now - this.rampSetAt >= RAMP_RETIME_MS) {
      this.rampSetAt = now
      this.rampMs = clamp(
        RAMP_CHARACTERS / Math.max(this.pace.speed, 1e-3),
        RAMP_MIN_MS,
        RAMP_MAX_MS,
      )
    }
    let limit = this.edge.count
    this.trail.forEach((position, index) => {
      const share = (index + 1) / 3
      const target = Math.min(
        limit,
        Math.max(
          Math.floor(this.countAt(now - share * this.rampMs)),
          this.edge.count - Math.round(share * RAMP_MAX_CHARACTERS),
        ),
      )
      position.seek(target)
      limit = position.count
    })
  }

  private drain(): void {
    if (this.drained) return
    this.drained = true
    if (this.fallback !== undefined) this.clock.env.clearTimer(this.fallback)
    this.fallback = undefined
    this.onDrained?.()
  }

  /** Brings the veil and the bands up to the positions; unmoved ranges stay as they are. */
  private paint(): void {
    if (this.edge.count < this.pace.total) {
      this.veil.show(
        this.edge.container,
        this.edge.boundary,
        this.root,
        this.root.childNodes.length,
      )
    } else {
      this.veil.clear()
    }

    let end = this.edge
    for (let index = 0; index < 3; index += 1) {
      const start = this.trail[index]!
      const band = this.bands[index]!
      if (start.count < end.count) {
        band.show(start.container, start.boundary, end.container, end.boundary)
      } else {
        band.clear()
      }
      end = start
    }
  }
}
/** Where nothing is ever veiled: no API, so text shows as it lands. */
class InertCursor implements RevealCursor {
  readonly tracking = false
  private drained = false
  constructor(private readonly onDrained: (() => void) | undefined) {}
  appended(): void {}
  changed(): void {}
  holdBox(): void {}
  reset(): void {}
  finish(): void {
    if (this.drained) return
    this.drained = true
    this.onDrained?.()
  }
  dispose(): void {}
}

export function createRevealClock(env: RevealEnvironment): RevealClock {
  const veil = env.highlight(REVEAL_VEIL)
  const [nearest, middle, farthest] = REVEAL_FRESH.map((name) => env.highlight(name))
  if (!veil || !nearest || !middle || !farthest) {
    return {
      attach: (_root, options) => new InertCursor(options?.onDrained),
      enabled: () => false,
    }
  }
  const attached = new Set<Cursor>()
  const awake = new Set<Cursor>()
  let frame: number | undefined
  /** The previous frame's time while the clock runs frame after frame. */
  let previous: number | undefined
  const tick = (now: number) => {
    frame = undefined
    if (previous !== undefined && now - previous > STALL_MS) {
      stalls.at = now
      for (const cursor of awake) cursor.revealNow()
    }
    for (const cursor of awake) if (!cursor.step(now)) awake.delete(cursor)
    if (awake.size > 0) {
      previous = now
      frame = env.requestFrame(tick)
    } else previous = undefined
  }
  const internals: ClockInternals = {
    env,
    veil,
    fresh: [nearest, middle, farthest],
    wake(cursor) {
      awake.add(cursor)
      frame ??= env.requestFrame(tick)
    },
    forget(cursor) {
      attached.delete(cursor)
      awake.delete(cursor)
      if (awake.size === 0 && frame !== undefined) {
        env.cancelFrame(frame)
        frame = undefined
        previous = undefined
      }
    },
  }
  env.onMotionChange(() => {
    if (env.motionAllowed()) return
    for (const cursor of attached) cursor.revealNow()
  })
  return {
    attach(root, options) {
      const cursor = new Cursor(internals, root, options?.onDrained)
      attached.add(cursor)
      return cursor
    },
    enabled: () => env.motionAllowed(),
  }
}

/**
 * Whether the soft leading edge is drawn: its three bands are painted by the
 * `::highlight(yl-fresh-*)` rules in styles/features/stream.css, so the newest words of an answer
 * arrive through a short fade instead of appearing at a hard edge. Off, the bands go to highlights
 * the browser never sees, so it doesn't redraw them every frame.
 */
const SOFT_EDGE = true

function browserEnvironment(): RevealEnvironment {
  const supported =
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    typeof Highlight === 'function' &&
    typeof StaticRange === 'function'
  const reducedMotion =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : undefined
  return {
    now: () => performance.now(),
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
    setTimer: (callback, ms) => window.setTimeout(callback, ms),
    clearTimer: (handle) => window.clearTimeout(handle),
    highlight(name) {
      if (!supported) return undefined
      if (!SOFT_EDGE && (REVEAL_FRESH as readonly string[]).includes(name))
        return { add: () => {}, delete: () => {} }
      const existing = CSS.highlights.get(name)
      if (existing) return existing
      const highlight = new Highlight()
      CSS.highlights.set(name, highlight)
      return highlight
    },
    createRange: (init) => new StaticRange(init),
    motionAllowed: () => !reducedMotion?.matches && document.visibilityState !== 'hidden',
    onMotionChange(listener) {
      reducedMotion?.addEventListener('change', listener)
      document.addEventListener('visibilitychange', listener)
    },
  }
}

let defaultClock: RevealClock | undefined

/** The app-wide clock: one animation frame loop for every live message. */
export function revealClock(): RevealClock {
  return (defaultClock ??= createRevealClock(browserEnvironment()))
}

/** Tests swap in a clock driven by their own frames; undefined restores the browser's. */
export function replaceRevealClock(clock: RevealClock | undefined): void {
  defaultClock = clock
}
