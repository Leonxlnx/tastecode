import { TasteLink } from '../../modules/tastecode-link'
import { Connection } from '../link/connection'
import { loadPairing, parsePairingLink, savePairing, type Pairing } from '../link/pairing'
import { Store } from '../store'
import { Catalog } from './catalog'
import { Projects } from './projects'
import { ThreadSessions } from './thread-session'

type AppState = {
  connection: Connection
  projects: Projects
  catalog: Catalog
  sessions: ThreadSessions
  pairing: Store<Pairing | undefined>
  /** The computer a pairing under way would replace; it stays stored until the new one answers. */
  replaced: Pairing | undefined
  /** Why a pairing did not work, once the phone went back to the computer it had. */
  pairingProblem: Store<string | undefined>
}

function create(): AppState {
  const connection = new Connection()
  const state: AppState = {
    connection,
    projects: new Projects(connection),
    catalog: new Catalog(connection),
    sessions: new ThreadSessions(connection),
    pairing: new Store<Pairing | undefined>(loadPairing()),
    replaced: undefined,
    pairingProblem: new Store<string | undefined>(undefined),
  }
  connection.onPairingChange((next) => {
    if (next.secret === undefined) state.replaced = undefined
    state.pairing.set(next)
  })
  connection.status.subscribe(() => {
    const status = connection.status.get()
    if (status.phase !== 'refused' || !state.replaced) return
    goBack(state, state.replaced)
    state.pairingProblem.set(status.error)
  })
  return state
}

/** Every computer starts clean: nothing of another one's chats remains. */
function forgetChats({ sessions, projects, catalog }: AppState): void {
  sessions.clear()
  projects.state.set({ status: 'idle', error: undefined, projects: [], activity: {} })
  catalog.state.set({ status: 'idle', sources: [] })
  catalog.hidden.set(new Set())
}

/** Gives up a pairing under way and connects to the computer it would have replaced. */
function goBack(state: AppState, previous: Pairing): void {
  state.replaced = undefined
  forgetChats(state)
  state.connection.start(previous)
  state.pairing.set(previous)
}

// One link per process. Fast Refresh re-runs this module during development;
// a second Connection would answer the native link's events beside the first.
const holder = globalThis as typeof globalThis & { __tastecode?: AppState }
const state = (holder.__tastecode ??= create())

export const { connection, projects, catalog, sessions, pairing, pairingProblem } = state

/** Connects to the paired computer, if there is one. */
export function startLink(): void {
  const current = pairing.get()
  if (current) connection.start(current)
}

/** The computer this phone is paired with, also while a pairing with another is under way. */
function established(): Pairing | undefined {
  const current = pairing.get()
  return current?.secret === undefined ? current : state.replaced
}

/**
 * Which computer a pairing link would replace, and with which. Nothing when
 * there is none yet, or when the link is from the computer already paired.
 */
export function replacedBy(link: string): { from: string; to: string } | undefined {
  const next = parsePairingLink(link)
  const previous = established()
  if (!previous || previous.key === next.key) return undefined
  return { from: previous.label ?? previous.name, to: next.name }
}

/**
 * Pairs with the computer a pairing link names and connects. The pairing
 * secret goes in the first link's handshake; the computer forgets it once used.
 */
export function pairWith(link: string): Pairing {
  const next = parsePairingLink(link)
  const previous = established()
  if (previous?.key === next.key && previous.label) next.label = previous.label
  state.replaced = previous
  pairingProblem.set(undefined)
  forgetChats(state)
  // A pairing this one replaces stays stored until the new computer answers.
  if (!previous) savePairing(next)
  pairing.set(next)
  connection.start(next)
  return next
}

/**
 * Forgets the computer and this phone's key; the computer must pair it again.
 * While a pairing is replacing another, only that one is given up.
 */
export function forgetComputer(): void {
  if (state.replaced) {
    goBack(state, state.replaced)
    return
  }
  connection.stop()
  TasteLink.forgetPairing()
  forgetChats(state)
  pairing.set(undefined)
}
