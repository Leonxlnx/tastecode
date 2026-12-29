import { Alert } from 'react-native'
import { routeComputer } from '../link/deep-links'
import { Connection } from '../link/connection'
import {
  savedComputers,
  savePairing,
  removePairing,
  loadPairing,
  parsePairingLink,
  PairingLinkError,
  type Pairing,
} from '../link/pairing'
import { Store } from '../store'
import { Catalog } from './catalog'
import { Limits } from './limits'
import { Projects } from './projects'
import { ThreadSessions } from './thread-session'

type AppState = {
  connection: Connection
  projects: Projects
  catalog: Catalog
  limits: Limits
  sessions: ThreadSessions
  pairing: Store<Pairing | undefined>
}

function create(): AppState {
  const connection = new Connection()
  const state = {
    connection,
    projects: new Projects(connection),
    catalog: new Catalog(connection),
    limits: new Limits(connection),
    sessions: new ThreadSessions(connection),
    pairing: new Store<Pairing | undefined>(loadPairing()),
  }
  connection.onPairingChange((next) => state.pairing.set(next))
  // The model picker names the same percentages, and in the same moment.
  state.limits.state.subscribe(() => state.catalog.showLimits(state.limits.state.get()))
  return state
}

// One link per process. Fast Refresh re-runs this module during development;
// a second Connection would answer the native link's events beside the first.
const holder = globalThis as typeof globalThis & { __tastecode?: AppState }
const state = (holder.__tastecode ??= create())

export const { connection, projects, catalog, limits, sessions, pairing } = state

routeComputer(
  (key) => {
    if (pairing.get()?.key === key) return true
    if (!savedComputers().some((item) => item.key === key)) return false
    switchComputer(key)
    return true
  },
  () => pairing.get()?.key,
)

/** Connects to the paired computer, if there is one. */
export function startLink(): void {
  const current = pairing.get()
  if (current) connection.start(current)
}

/**
 * Pairs with the computer a pairing link names and connects. The pairing
 * secret stays in memory until the computer confirms the encrypted session.
 */
export function pairWith(link: string, confirmed?: boolean, label?: string): Pairing {
  const next = parsePairingLink(link)
  const computers = savedComputers()
  const known = computers.find((item) => item.key === next.key)
  if (!known && !confirmed && computers.some((item) => item.name === next.name)) {
    if (confirmed === undefined) {
      // The system Camera's link already asked to pair, but did not show a changed key.
      Alert.prompt(
        'Different computer key',
        'Only add this key if the code is from your computer. Give this computer a name to tell them apart.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Add Computer',
            onPress: (name) => {
              try {
                pairWith(link, true, name)
              } catch (error) {
                Alert.alert(
                  'Could not pair',
                  error instanceof Error ? error.message : String(error),
                )
              }
            },
          },
        ],
        'plain-text',
        'Other ' + next.name,
      )
      return next
    }
    throw new PairingLinkError(
      'The computer key has changed. Check the code on your computer before adding it.',
    )
  }
  if (known?.label) next.label = known.label
  if (!known && computers.some((item) => (item.label ?? item.name) === next.name)) {
    const chosen = label?.trim().slice(0, 80) || 'Other ' + next.name
    next.label = computers.some((item) => (item.label ?? item.name) === chosen)
      ? chosen + ' · ' + next.key.slice(0, 4)
      : chosen
  }
  activate(next)
  return next
}

function activate(next?: Pairing): void {
  connection.stop()
  sessions.clear()
  projects.state.set({ status: 'idle', error: undefined, projects: [], activity: {} })
  catalog.state.set({ status: 'idle', sources: [] })
  catalog.hidden.set(new Set())
  catalog.defaults.set(null)
  pairing.set(next)
  if (next) connection.start(next)
}

export function switchComputer(key: string): void {
  const next = savedComputers().find((item) => item.key === key)
  if (!next) throw new Error('Pair this computer first.')
  savePairing(next)
  activate(next)
}

export async function forgetComputer(): Promise<boolean> {
  const current = pairing.get()
  if (!current || current.secret) return false
  const status = connection.status.get()
  let removed = status.phase === 'refused' && status.code === 'not_paired'
  if (connection.status.get().phase === 'open') {
    try {
      removed = (await connection.request('phone.leave', {}, 2500)).removed
    } catch {
      // An older desktop or a lost reply cannot confirm removal.
    }
  }
  const next = removePairing(current.key)
  if (pairing.get()?.key === current.key) activate(next)
  return removed
}
