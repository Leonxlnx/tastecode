/**
 * "Continue at <reset time>" (the designer's chat/resume.ts): a chat stopped at its account's
 * limit is armed to carry on by itself once THAT account's window has reset. Kept in the
 * window's storage, so it outlives a restart, and shared by every window of the app.
 *
 * The line that holds (Leon, 3 November): an armed turn never moves to another account. It
 * remembers the agent and the account it was armed on; it goes out once, on that account,
 * or not at all. It is dropped, never sent, when the chat is on another agent or account by
 * then, when the account is gone or signed out, or when the readings say the reset moved.
 * Another account is only ever used by the person's own click ("Continue on …", Cards.tsx).
 *
 * The decision (`decide`) is pure and takes the clock as input; `fireDue` sends what is due,
 * at most once per arming across windows (a Web Lock around a fresh read of the storage).
 */
import { useSyncExternalStore } from 'react'
import type { Agent, ChatSetup } from '@yolren/contracts'
import { sameSource } from '../engine/core/sources'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** The designer's words for the message an armed turn sends. */
export const CONTINUE = 'Continue where you left off.'

const KEY = 'yolren.chat.resumeAt'
/** After the reset time, how long the readings get to say the window is back before the
    turn goes anyway (the designer's minute). */
export const GRACE_MS = 60_000

export type Armed = {
  /** The turn that stopped at the limit. */
  turn: string
  /** When the account's window resets, by the readings when it was armed. */
  at: number
  /** The agent and the account it was armed on: the only ones it may go out on. */
  agent: string
  account: string
  /** The chat's setup when armed, for a chat not open in this window when it goes. */
  setup: ChatSetup
}

const isArmed = (value: unknown): value is Armed => {
  if (!value || typeof value !== 'object') return false
  const one = value as Record<string, unknown>
  return (
    typeof one['turn'] === 'string' &&
    typeof one['at'] === 'number' &&
    Number.isFinite(one['at']) &&
    typeof one['agent'] === 'string' &&
    typeof one['account'] === 'string' &&
    !!one['account'] &&
    !!one['setup'] &&
    typeof one['setup'] === 'object'
  )
}

/** What the storage holds now. An entry without its account (an older shape) is never kept:
    it could not say which account it belongs to. */
function read(): Record<string, Armed> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object') return {}
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => isArmed(value)))
  } catch {
    return {}
  }
}

let armed = read()
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

function write(next: Record<string, Armed>) {
  armed = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Not kept past this window: it still goes from here.
  }
  tell()
}

// Another window armed or dropped one.
if (typeof window !== 'undefined')
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY && event.key !== null) return
    armed = read()
    tell()
  })

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useArmed = (chat: string) => useSyncExternalStore(subscribe, () => armed[chat])
/** Whether this turn of the chat is the armed one: a yes/no, so a turn re-renders only when it
    changes. It keeps the card (and its "Don't continue") on screen after a restart, before
    the account's limits are read again. */
export const useArmedTurn = (chat: string | undefined, turn: string) =>
  useSyncExternalStore(subscribe, () => !!chat && armed[chat]?.turn === turn)
export const armedNow = (): Readonly<Record<string, Armed>> => armed

export const armResume = (chat: string, entry: Armed) => write({ ...read(), [chat]: entry })

/** Drops a chat's armed turn, if it has one: the person sent something else, stopped it,
    deleted the chat, moved it, or said "Don't continue". */
export function disarmResume(chat: string) {
  const now = read()
  if (!(chat in now) && !(chat in armed)) return
  write(Object.fromEntries(Object.entries(now).filter(([key]) => key !== chat)))
}

/** The chat as the window knows it when an armed turn is looked at. */
export type Look = {
  now: number
  /** When this window started: an arming whose time passed before it was due while the app
      was closed is not sent late. */
  started: number
  agents: readonly Agent[]
  /** The chat's agent and account now, where the window knows them. */
  chatAgent?: string | undefined
  chatAccount?: string | undefined
  /** A turn of the chat is running. */
  busy: boolean
  /** The chat has moved on past the stopped turn (another message or turn came after it). */
  newer?: boolean
  /** The chat's log is not here yet (not opened since the start), so whether it moved on, and
      where to, is not known. */
  unread?: boolean
}

/** `send`: now, once. `read`: it is time, but the chat has to be read first. `wait`: not yet. `drop`: never (it is forgotten). `missed`: its time
    passed while the app was closed; it is forgotten and the card asks instead. */
export type Decision = 'send' | 'read' | 'wait' | 'drop' | 'missed'

const OUT = new Set(['held', 'spent'])

export function decide(entry: Armed, look: Look): Decision {
  if (look.newer) return 'drop'
  // Moved to another agent or account since: never sent there.
  if (look.chatAgent !== undefined && look.chatAgent !== entry.agent) return 'drop'
  if (look.chatAccount !== undefined && look.chatAccount !== entry.account) return 'drop'
  const agent = look.agents.find((one) => one.id === entry.agent || sameSource(one.id, entry.agent))
  const account = agent?.accounts.find((one) => one.id === entry.account)
  if (look.agents.length > 0 && (!agent || !account)) return 'drop'
  if (account?.signedIn === false) return 'drop'
  const due = entry.at + GRACE_MS
  if (due < look.started) return 'missed'
  if (look.busy) return 'wait'
  if (!account || account.signedIn !== true) return look.now >= due ? 'drop' : 'wait'
  if (account.standing === 'off') return 'drop'
  const go = look.unread ? 'read' : 'send'
  if (account.standing === 'ready') return go
  if (OUT.has(account.standing)) {
    const back = account.until ?? latestReset(account.limits)
    // The readings say it is full until later than it was armed for: the reset moved.
    if (back !== undefined && back > due) return 'drop'
  }
  return look.now >= due ? go : 'wait'
}

const latestReset = (limits: readonly { percent: number; resetsAt?: number; kind: string }[]) =>
  limits
    .filter((limit) => limit.kind !== 'model' && limit.percent >= 100 && limit.resetsAt)
    .reduce<number | undefined>((most, limit) => Math.max(most ?? 0, limit.resetsAt!), undefined)

/** Runs `fn` while no other window of the app runs it for the same name; where the browser has
    no Web Locks, in this window only. */
export async function alone(name: string, fn: () => void) {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return fn()
  await locks.request(name, { ifAvailable: true }, (lock) => {
    if (lock) fn()
  })
}

export type FireDeps = {
  look: (chat: string, entry: Armed) => Look
  /** Sends the armed turn's message in the chat, with this setup: on the chat's own account. */
  send: (chat: string, setup: ChatSetup) => void
  /** Reads a chat that is not open here; the next look knows what is in it. */
  read: (chat: string) => void
  /** Asks for fresh readings (once per arming, at its reset time). */
  refresh: () => void
}

const refreshed = new Set<string>()

/**
 * Looks at every armed chat and does what `decide` says. A send first takes the chat's
 * lock, reads the storage again, and drops the entry before sending, so the same arming goes
 * out at most once whatever the windows, the timers or a restart do.
 */
export async function fireDue(deps: FireDeps) {
  for (const [chat, entry] of Object.entries(read())) {
    const look = deps.look(chat, entry)
    const tag = `${chat}:${entry.turn}:${entry.at}`
    if (look.now >= entry.at && !refreshed.has(tag)) {
      refreshed.add(tag)
      deps.refresh()
    }
    const decision = decide(entry, look)
    if (decision === 'wait') continue
    if (decision === 'read') {
      deps.read(chat)
      continue
    }
    await alone(`yolren.resume:${chat}`, () => {
      const still = read()[chat]
      if (!still || still.turn !== entry.turn || still.at !== entry.at) return
      disarmResume(chat)
      if (decision !== 'send') return
      const { account: _never, ...setup } = { ...still.setup, agent: still.agent }
      deps.send(chat, setup)
    })
  }
}

/** For tests: forget what this window holds and read the storage again. */
export function reloadResumes() {
  armed = read()
  refreshed.clear()
  tell()
}
