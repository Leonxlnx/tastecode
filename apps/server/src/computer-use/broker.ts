import { randomUUID } from 'node:crypto'
import {
  COMPUTER_USE_STOP_LABEL,
  PRODUCT_NAME,
  type ApprovalDecision,
  type ComputerUseStatus,
  type DomainEvent,
} from '@harness/contracts'
import { AgentToolError, type AgentToolsCaller } from '../agent-tools-mcp.js'
import { ComputerDriverError, type ComputerDriver, type MouseButton } from './driver.js'
import type { ComputerUseIndicator } from './indicator.js'
import { parseKeys, pictureSize, toScreen, type KeyCombo, type Point } from './geometry.js'

/** What an agent asked the computer to do; coordinates are pixels of the latest screenshot. */
export type ComputerRequest =
  | { action: 'screenshot' }
  | { action: 'click'; x: number; y: number; button: MouseButton; clicks: number }
  | { action: 'type'; text: string }
  | { action: 'key'; keys: string }
  | { action: 'scroll'; x: number; y: number; dx: number; dy: number }

/** What the agent reads back: a line of facts, and the picture for a screenshot. */
export type ComputerAnswer = { text: string; png?: string }

export interface ComputerUseHost {
  /**
   * The chat's running turn. Throws an AgentToolError for a chat that may not use the
   * computer: closed, a sub-agent or side chat, or not in a turn.
   */
  turnOf(threadId: string): string
  /** Puts an event on the chat's transcript, as the agent's own approvals are. */
  record(threadId: string, event: DomainEvent): void
  /** Stops the chat's running turn. */
  interrupt(threadId: string): Promise<void>
  /** The user's setting; off until they turn it on. */
  enabled(): boolean
  setEnabled(enabled: boolean): void
  /** Who controls the computer changed, or the setting did. */
  changed(status: ComputerUseStatus): void
}

/** Every approval id the broker asks with starts with this. */
export const COMPUTER_APPROVAL_PREFIX = 'computer-use-'
/** How long one tool call waits for the user's answer before it tells the agent to call again. */
const ASK_WAIT_MS = 45_000
/** Allowed for the whole chat, as opposed to one turn of it. */
const WHOLE_CHAT = '*'

/** What the agent reads when the desktop did not confirm it shows that the computer is in use. */
export const COMPUTER_INDICATOR_REFUSED = `${PRODUCT_NAME} could not show that an agent is using the computer, so nothing was done. Continue without computer use.`

/**
 * What the chat shows the user, once per turn, when the desktop answered that it cannot show
 * that the computer is in use (its stop key is held by another app). Only words: what is
 * refused is decided where the refusal is, not here.
 */
export const COMPUTER_STOP_KEY_TAKEN = `${COMPUTER_USE_STOP_LABEL} is in use by another app, so computer use is off for this turn.`

/**
 * What the agent reads when its permission was taken back while its action was under way or
 * waited for its turn at the computer: the action ended, and the next one asks the user at the
 * computer first. It names no source on purpose: the same path runs for a phone's message, a
 * phone's pin, rename, settings or queue edit, a second client on this same computer, and a
 * queued prompt whose sender is no longer known, so all it can truly say is that the change was
 * not confirmed to come from the user at this computer.
 */
export const COMPUTER_ACTION_WITHDRAWN =
  'This chat received input or a change that is not confirmed to come from the user at this computer, so that action was ended before it finished. The next computer action asks the user at this computer first.'

/** What the agent reads when the user's Stop ended its action. */
const COMPUTER_USE_STOPPED = 'The user stopped computer use. Continue without it.'

/** The question the chat shows before its first action. */
export const COMPUTER_APPROVAL_REASON =
  'Control this computer: see the screen, move the pointer, click, type and press keys'

/**
 * Where an answer or a prompt came from: `desktop` only for a connection that proved it is
 * this computer's own app window; `phone` for a paired phone; `unknown` for anything else
 * (and whenever the server cannot tell). Only `desktop` may let an agent use the computer.
 */
export type ApprovalClient = 'desktop' | 'phone' | 'unknown'

/** What a client elsewhere is told when it tries to allow computer use. */
export const COMPUTER_ALLOW_ON_DESKTOP_ONLY = 'Computer use can only be allowed on the computer.'

/** An "allow" for computer use from a client that is not the window on this computer. */
export class ComputerUseAllowRefusedError extends Error {
  constructor() {
    super(COMPUTER_ALLOW_ON_DESKTOP_ONLY)
    this.name = 'ComputerUseAllowRefusedError'
  }
}

/** The ask was taken back because input from elsewhere reached the chat: ask anew. */
const WITHDRAWN = 'withdrawn'
type AskOutcome = ApprovalDecision | typeof WITHDRAWN

type Ask = {
  id: string
  threadId: string
  turnId: string
  answered: Promise<AskOutcome>
  resolve: (outcome: AskOutcome) => void
}

/**
 * Computer use for agents: the setting, the user's permission per chat, who controls the
 * computer right now, and Stop. It runs one action at a time for the whole computer, and only
 * one chat controls it at a time: two agents moving one pointer would undo each other.
 *
 * A chat asks before its first action, whatever its access level: "Allow" lets it act for the
 * rest of its turn, "Always this session" for the rest of the chat (until TasteCode quits or
 * the user presses Stop). Only the window on this computer can allow it: a paired phone may
 * say no or stop the turn, never allow. A chat controls the computer from its first allowed
 * action until its turn ends or the user stops it.
 */
export class ComputerUseBroker {
  #host: ComputerUseHost
  #driver: ComputerDriver | undefined
  #indicator: ComputerUseIndicator | undefined
  #now: () => number
  #askWaitMs: number
  #unavailable: string
  /** Chat -> WHOLE_CHAT, or the turn the user allowed. */
  #allowed = new Map<string, string>()
  /** Chat -> the turn in which the user said no; it is not asked again in that turn. */
  #declined = new Map<string, string>()
  #asks = new Map<string, Ask>()
  #askOf = new Map<string, Ask>()
  /**
   * Chat -> the turn in which the desktop said it cannot show that the computer is in use (its
   * stop key is taken). The rest of that turn is refused at once; the next turn tries again.
   */
  #cannotShow = new Map<string, string>()
  /** Chat -> when its control began. */
  #controlling = new Map<string, number>()
  /**
   * Chats whose permission was last taken by withdraw(), not by a Stop: only the wording an
   * agent reads depends on it, never what is refused or asked.
   */
  #withdrawn = new Set<string>()
  /** Chat -> ends that chat's action under way. */
  #stops = new Map<string, AbortController>()
  /** The chat whose action the driver runs now. */
  #acting: string | undefined
  #busy = false
  #waiting: Array<() => void> = []

  /** Without a driver this platform has no computer use: never offered, every call refused. */
  constructor(
    host: ComputerUseHost,
    driver: ComputerDriver | undefined,
    options: {
      now?: () => number
      askWaitMs?: number
      /** Why there is no driver, as the agent reads it. */
      unavailable?: string
      /**
       * The desktop's pill and stop key. No action runs before it confirms them; without one,
       * every action is refused.
       */
      indicator?: ComputerUseIndicator
    } = {},
  ) {
    this.#host = host
    this.#driver = driver
    this.#indicator = options.indicator
    this.#now = options.now ?? Date.now
    this.#askWaitMs = options.askWaitMs ?? ASK_WAIT_MS
    this.#unavailable =
      options.unavailable ??
      `Computer use is not available on this computer's system yet. Continue without it.`
  }

  status(): ComputerUseStatus {
    return {
      available: this.#driver !== undefined,
      enabled: this.#host.enabled(),
      controlling: [...this.#controlling].map(([threadId, since]) => ({ threadId, since })),
    }
  }

  /** Whether agents get the tools: the platform has a driver and the user turned it on. */
  offered(): boolean {
    return this.#driver !== undefined && this.#host.enabled()
  }

  setEnabled(enabled: boolean): ComputerUseStatus {
    this.#host.setEnabled(enabled)
    if (!enabled) {
      // Off ends every chat's control and permission; their turns go on without the tools.
      for (const threadId of this.#chats()) this.#revoke(threadId)
      this.#driver?.close()
    }
    this.#changed()
    return this.status()
  }

  /**
   * The user's Stop: the chat's action under way ends, its permission goes (its next action
   * asks again) and its turn stops. Without a chat, every chat's.
   */
  stop(threadId?: string): ComputerUseStatus {
    const chats = threadId === undefined ? this.#chats() : [threadId]
    for (const chat of chats) {
      // A chat allowed to act ("Always" included) in a running turn may act at any moment, even
      // if it has not yet in this turn: its turn stops too. A chat with no turn has none to stop.
      const involved =
        this.#controlling.has(chat) ||
        this.#askOf.has(chat) ||
        (this.#allowed.has(chat) && this.#inTurn(chat))
      this.#revoke(chat)
      if (involved) void this.#host.interrupt(chat).catch(() => undefined)
    }
    this.#changed()
    return this.status()
  }

  /** The chat's turn ended: its control, a permission for that turn and an open ask end too. */
  turnEnded(threadId: string): void {
    const ask = this.#askOf.get(threadId)
    if (ask) this.#settle(ask, 'deny')
    if (this.#allowed.get(threadId) !== WHOLE_CHAT) this.#allowed.delete(threadId)
    this.#declined.delete(threadId)
    this.#cannotShow.delete(threadId)
    this.#withdrawn.delete(threadId)
    // A turn the user stopped must not go on typing inside the helper.
    this.#endAction(threadId)
    if (this.#controlling.delete(threadId)) this.#changed()
  }

  /**
   * Input that did not come from this computer's window reached the chat (a phone's message,
   * steer or answer, or a queued prompt from one starting). An "Allow" or "Always" given at
   * the computer does not carry over to it: the chat's next action asks again, and only the
   * computer can allow it. A question already open is asked anew, so an answer given at the
   * computer always comes after that input. An action already under way ends too: it was
   * allowed before that input, so it does not run on after it.
   */
  withdraw(threadId: string): void {
    if (this.#allowed.delete(threadId)) this.#withdrawn.add(threadId)
    const ask = this.#askOf.get(threadId)
    if (ask) this.#settle(ask, WITHDRAWN)
    this.#endAction(threadId, WITHDRAWN)
  }

  /**
   * The chat was stopped some other way (its Stop button, Stop all, a stop of the turn):
   * its permission, "Always" included, an open ask and the action under way end.
   */
  stopped(threadId: string): void {
    this.forget(threadId)
  }

  /** The chat closed: nothing of it is kept. */
  forget(threadId: string): void {
    const held = this.#chats().includes(threadId)
    this.#revoke(threadId)
    if (held) this.#changed()
  }

  /**
   * The user's answer to a computer-use ask. Returns false for an approval that is not one,
   * so the orchestrator hands it to the chat's agent instead. Throws
   * ComputerUseAllowRefusedError when a client elsewhere tries to allow it: that client may
   * still say no or stop the turn, and the ask stays open for the computer.
   */
  answer(
    threadId: string,
    approvalId: string,
    decision: ApprovalDecision,
    client: ApprovalClient,
  ): boolean {
    const ask = this.#asks.get(approvalId)
    const ours = ask !== undefined || approvalId.startsWith(COMPUTER_APPROVAL_PREFIX)
    if (
      ours &&
      client !== 'desktop' &&
      (decision === 'approve' || decision === 'approve-session')
    ) {
      throw new ComputerUseAllowRefusedError()
    }
    // A late answer to an ask that already ended stays here; no agent knows its id.
    if (!ask) return approvalId.startsWith(COMPUTER_APPROVAL_PREFIX)
    if (ask.threadId !== threadId) return false
    if (decision === 'approve' || decision === 'approve-session') this.#withdrawn.delete(threadId)
    if (decision === 'approve') this.#allowed.set(threadId, ask.turnId)
    else if (decision === 'approve-session') this.#allowed.set(threadId, WHOLE_CHAT)
    else this.#declined.set(threadId, ask.turnId)
    this.#settle(ask, decision)
    if (decision === 'abort') void this.#host.interrupt(threadId).catch(() => undefined)
    return true
  }

  async run(
    caller: AgentToolsCaller,
    request: ComputerRequest,
    signal: AbortSignal,
  ): Promise<ComputerAnswer> {
    const driver = this.#driver
    if (!driver) throw new AgentToolError(this.#unavailable)
    if (!this.#host.enabled()) {
      throw new AgentToolError(
        `Computer use is off. The user can turn it on in ${PRODUCT_NAME}'s settings; until then, continue without it.`,
      )
    }
    // A wrong key name is the agent's to fix, before anyone is asked anything.
    const combo = request.action === 'key' ? keysOf(request.keys) : undefined
    const threadId = caller.threadId
    const turnId = this.#host.turnOf(threadId)
    this.#refuseIfAnotherControls(threadId)
    // The desktop already said it cannot show this turn's use: no pill, no stop key, no action.
    if (this.#cannotShow.get(threadId) === turnId) {
      throw new AgentToolError(COMPUTER_INDICATOR_REFUSED)
    }
    await this.#permission(threadId, turnId, signal)
    const release = await this.#lock(signal)
    try {
      // While it waited, the turn may have ended, the user may have pressed Stop, another
      // chat may have taken over, or the desktop may have refused an action ahead of it.
      if (!this.#stillTurn(threadId, turnId)) {
        throw new AgentToolError('The turn ended. Continue without computer use.')
      }
      if (this.#cannotShow.get(threadId) === turnId) {
        throw new AgentToolError(COMPUTER_INDICATOR_REFUSED)
      }
      if (!this.#isAllowed(threadId, turnId)) {
        // Nobody pressed Stop when input from elsewhere took the permission back.
        throw new AgentToolError(
          this.#withdrawn.has(threadId) ? COMPUTER_ACTION_WITHDRAWN : COMPUTER_USE_STOPPED,
        )
      }
      this.#refuseIfAnotherControls(threadId)
      if (!this.#controlling.has(threadId)) {
        this.#controlling.set(threadId, this.#now())
        this.#changed()
      }
      const stop = new AbortController()
      this.#stops.set(threadId, stop)
      this.#acting = threadId
      // The agent hung up (its engine cancelled the call): the action under way ends too.
      const hungUp = () => this.#endAction(threadId)
      signal.addEventListener('abort', hungUp, { once: true })
      const acting = AbortSignal.any([signal, stop.signal])
      try {
        // Nothing reaches the computer until the desktop shows that an agent uses it, with Stop.
        const shown = (await this.#indicator?.shown(acting)) === true
        // The desktop's refusal holds for the rest of the turn whatever else ended this action
        // meanwhile (a Stop, input from elsewhere, a hang-up): the chat gives control back now,
        // so it does not stay "controlling" without a pill, and later actions do not wait again.
        const refused = !shown && this.#indicator?.refused() === true
        if (refused) {
          const told = this.#cannotShow.get(threadId) === turnId
          this.#cannotShow.set(threadId, turnId)
          if (this.#controlling.delete(threadId)) this.#changed()
          // The user is told why once per turn; the agent reads its own refusal per action.
          if (!told) this.#tellCannotShow(threadId, turnId)
        }
        // While it waited on the pill the user may have stopped it, input from elsewhere may
        // have taken the permission back, or the turn may have ended.
        if (stop.signal.aborted || !this.#controlling.has(threadId)) {
          throw new AgentToolError(refused ? COMPUTER_INDICATOR_REFUSED : endedBecause(stop.signal))
        }
        if (!this.#stillTurn(threadId, turnId)) {
          throw new AgentToolError('The turn ended. Continue without computer use.')
        }
        if (!this.#isAllowed(threadId, turnId)) {
          throw new AgentToolError(COMPUTER_ACTION_WITHDRAWN)
        }
        if (!shown) throw new AgentToolError(COMPUTER_INDICATOR_REFUSED)
        return await this.#act(driver, request, combo, acting)
      } catch (error) {
        // A refusal or an end this method already worded stays as it is.
        if (error instanceof AgentToolError) throw error
        if (stop.signal.aborted) throw new AgentToolError(endedBecause(stop.signal))
        if (error instanceof ComputerDriverError) throw new AgentToolError(error.message)
        throw error
      } finally {
        signal.removeEventListener('abort', hungUp)
        this.#acting = undefined
        if (this.#stops.get(threadId) === stop) this.#stops.delete(threadId)
      }
    } finally {
      release()
    }
  }

  /** Stop all: every chat's control and permission end; the caller stops their turns. */
  release(): void {
    const held = this.#chats().length > 0
    for (const threadId of this.#chats()) this.#revoke(threadId)
    this.#driver?.close()
    if (held) this.#changed()
  }

  dispose(): void {
    for (const threadId of this.#chats()) this.#revoke(threadId)
    this.#driver?.close()
  }

  async #act(
    driver: ComputerDriver,
    request: ComputerRequest,
    combo: KeyCombo | undefined,
    signal: AbortSignal,
  ): Promise<ComputerAnswer> {
    switch (request.action) {
      case 'screenshot': {
        const screen = await driver.screen(signal)
        const picture = pictureSize(screen)
        const shot = await driver.screenshot(picture, signal)
        return {
          text: JSON.stringify({
            width: picture.width,
            height: picture.height,
            screen: { width: shot.screen.width, height: shot.screen.height },
          }),
          png: shot.png,
        }
      }
      case 'click': {
        const at = await this.#onScreen(driver, request, signal)
        await driver.click(at, request.button, request.clicks, signal)
        const what =
          request.clicks === 2
            ? 'Double-clicked'
            : request.clicks === 3
              ? 'Triple-clicked'
              : 'Clicked'
        return {
          text: `${what}${request.button === 'left' ? '' : ` (${request.button} button)`} at (${request.x}, ${request.y}). Take a screenshot to see what changed.`,
        }
      }
      case 'type':
        await driver.type(request.text, signal)
        return { text: `Typed ${[...request.text].length} characters.` }
      case 'key':
        await driver.key(combo ?? keysOf(request.keys), signal)
        return { text: `Pressed ${request.keys}.` }
      case 'scroll': {
        const at = await this.#onScreen(driver, request, signal)
        await driver.scroll(at, request.dx, request.dy, signal)
        return { text: `Scrolled at (${request.x}, ${request.y}). Take a screenshot to see where.` }
      }
    }
  }

  async #onScreen(driver: ComputerDriver, point: Point, signal: AbortSignal): Promise<Point> {
    const screen = await driver.screen(signal)
    const at = toScreen(point, screen)
    if (!at) {
      const picture = pictureSize(screen)
      throw new AgentToolError(
        `(${point.x}, ${point.y}) is outside the screenshot, which is ${picture.width} x ${picture.height}. Take a screenshot and use its pixels.`,
      )
    }
    return at
  }

  async #permission(threadId: string, turnId: string, signal: AbortSignal): Promise<void> {
    if (this.#isAllowed(threadId, turnId)) return
    if (this.#declined.get(threadId) === turnId) {
      throw new AgentToolError(
        'The user did not allow computer use for this task. Continue without it.',
      )
    }
    let decision: AskOutcome | undefined
    do {
      let ask = this.#askOf.get(threadId)
      // An ask left from an earlier turn no longer stands.
      if (ask && ask.turnId !== turnId) {
        this.#settle(ask, 'deny')
        ask = undefined
      }
      ask ??= this.#ask(threadId, turnId)
      decision = await waitFor(ask.answered, signal, this.#askWaitMs)
      // Input from elsewhere reached the chat while it asked: the question goes up again.
    } while (decision === WITHDRAWN && this.#stillTurn(threadId, turnId))
    if (decision === 'approve' || decision === 'approve-session') return
    if (decision === WITHDRAWN) {
      throw new AgentToolError('The turn ended. Continue without computer use.')
    }
    if (decision === undefined) {
      throw new AgentToolError(
        'The user has not answered yet. Call the tool again to keep waiting, or continue without computer use.',
      )
    }
    throw new AgentToolError(
      'The user did not allow computer use for this task. Continue without it.',
    )
  }

  #stillTurn(threadId: string, turnId: string): boolean {
    try {
      return this.#host.turnOf(threadId) === turnId
    } catch {
      return false
    }
  }

  /** Whether the chat has a running turn that may use the computer. */
  #inTurn(threadId: string): boolean {
    try {
      this.#host.turnOf(threadId)
      return true
    } catch {
      return false
    }
  }

  #isAllowed(threadId: string, turnId: string): boolean {
    const allowed = this.#allowed.get(threadId)
    return allowed === WHOLE_CHAT || allowed === turnId
  }

  #refuseIfAnotherControls(threadId: string): void {
    for (const other of this.#controlling.keys()) {
      if (other !== threadId) {
        throw new AgentToolError(
          'Another chat controls this computer right now. Try again when it is done, or continue without it.',
        )
      }
    }
  }

  #ask(threadId: string, turnId: string): Ask {
    let resolve!: (outcome: AskOutcome) => void
    const answered = new Promise<AskOutcome>((settle) => (resolve = settle))
    const ask: Ask = {
      id: `${COMPUTER_APPROVAL_PREFIX}${randomUUID()}`,
      threadId,
      turnId,
      answered,
      resolve,
    }
    this.#asks.set(ask.id, ask)
    this.#askOf.set(threadId, ask)
    this.#host.record(threadId, {
      type: 'approval.requested',
      request: {
        id: ask.id,
        kind: 'permissions',
        reason: COMPUTER_APPROVAL_REASON,
        createdAt: this.#now(),
      },
    })
    return ask
  }

  /** A line on the chat, in the turn whose computer use the desktop could not show. */
  #tellCannotShow(threadId: string, turnId: string): void {
    this.#host.record(threadId, {
      type: 'item.completed',
      item: {
        id: `computer-stop-key-${randomUUID()}`,
        turnId,
        type: 'error',
        status: 'completed',
        text: COMPUTER_STOP_KEY_TAKEN,
        createdAt: this.#now(),
      },
    })
  }

  #settle(ask: Ask, outcome: AskOutcome): void {
    if (this.#asks.get(ask.id) !== ask) return
    this.#asks.delete(ask.id)
    if (this.#askOf.get(ask.threadId) === ask) this.#askOf.delete(ask.threadId)
    this.#host.record(ask.threadId, { type: 'approval.resolved', id: ask.id })
    ask.resolve(outcome)
  }

  /** Takes back everything a chat holds: its permission, an open ask, its action under way. */
  #revoke(threadId: string): void {
    const ask = this.#askOf.get(threadId)
    if (ask) this.#settle(ask, 'deny')
    this.#allowed.delete(threadId)
    this.#declined.delete(threadId)
    this.#cannotShow.delete(threadId)
    this.#withdrawn.delete(threadId)
    this.#controlling.delete(threadId)
    this.#endAction(threadId)
  }

  /** Ends the chat's action under way, if any. */
  #endAction(threadId: string, reason?: typeof WITHDRAWN): void {
    const stop = this.#stops.get(threadId)
    if (stop) {
      this.#stops.delete(threadId)
      stop.abort(reason)
    }
    // Typing a long text goes on inside the helper; ending the helper is what stops it.
    if (this.#acting === threadId) this.#driver?.close()
  }

  #chats(): string[] {
    return [
      ...new Set([
        ...this.#controlling.keys(),
        ...this.#allowed.keys(),
        ...this.#askOf.keys(),
        ...this.#declined.keys(),
      ]),
    ]
  }

  #changed(): void {
    this.#indicator?.set(this.#controlling.size > 0)
    this.#host.changed(this.status())
  }

  async #lock(signal: AbortSignal): Promise<() => void> {
    while (this.#busy) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          signal.removeEventListener('abort', onAbort)
          resolve()
        }
        const onAbort = () => {
          const index = this.#waiting.indexOf(wake)
          if (index >= 0) this.#waiting.splice(index, 1)
          reject(new AgentToolError('The call was cancelled.'))
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        this.#waiting.push(wake)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    }
    this.#busy = true
    let released = false
    return () => {
      if (released) return
      released = true
      this.#busy = false
      this.#waiting.shift()?.()
    }
  }
}

/** Why an action under way was ended, as the agent reads it. */
function endedBecause(stop: AbortSignal): string {
  return stop.reason === WITHDRAWN ? COMPUTER_ACTION_WITHDRAWN : COMPUTER_USE_STOPPED
}

function keysOf(keys: string): KeyCombo {
  try {
    return parseKeys(keys)
  } catch (error) {
    throw new AgentToolError(error instanceof Error ? error.message : String(error))
  }
}

/** The answer, or undefined when `ms` passed first; rejects when the call is cancelled. */
function waitFor<T>(promise: Promise<T>, signal: AbortSignal, ms: number): Promise<T | undefined> {
  if (signal.aborted) return Promise.reject(new AgentToolError('The call was cancelled.'))
  return new Promise<T | undefined>((resolve, reject) => {
    const timer = setTimeout(() => finish(() => resolve(undefined)), ms)
    const onAbort = () => finish(() => reject(new AgentToolError('The call was cancelled.')))
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      settle()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    )
  })
}
