/**
 * Messages the desktop process sends this server over its private channel (the utility
 * process's parent port, or Node IPC in the legacy launch). Nothing else can reach it.
 */
export type DesktopMessage =
  | { type: 'shutdown' }
  | { type: 'stopComputerUse' }
  /** It shows (or cannot show) the computer-use pill for the server's notice `seq`. */
  | { type: 'computerUseShown'; seq: number; shown: boolean }
  /** It ended the terminals of the server's request `seq` (desktop-terminals.ts). */
  | { type: 'terminalsEnded'; seq: number }

/** Mirrored in apps/desktop/src/server-supervisor.ts. */
export const COMPUTER_USE_SHOWN_MESSAGE = 'harness:computerUseShown'
/** Mirrored in apps/desktop/src/server-supervisor.ts. */
export const TERMINALS_ENDED_MESSAGE = 'harness:terminalsEnded'

const hasExactly = (value: object, keys: string[]) =>
  Reflect.ownKeys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))

/** The desktop's message, or undefined for anything else: exactly its fields, nothing more. */
export function desktopMessage(value: unknown): DesktopMessage | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  if (!('type' in value)) return undefined
  if (hasExactly(value, ['type'])) {
    if (value.type === 'harness:shutdown') return { type: 'shutdown' }
    // The desktop's stop key, or its main window closing or hiding.
    if (value.type === 'harness:stopComputerUse') return { type: 'stopComputerUse' }
    return undefined
  }
  if (
    value.type === COMPUTER_USE_SHOWN_MESSAGE &&
    hasExactly(value, ['type', 'seq', 'shown']) &&
    'seq' in value &&
    'shown' in value &&
    Number.isSafeInteger(value.seq) &&
    typeof value.shown === 'boolean'
  )
    return { type: 'computerUseShown', seq: value.seq as number, shown: value.shown }
  if (
    value.type === TERMINALS_ENDED_MESSAGE &&
    hasExactly(value, ['type', 'seq']) &&
    'seq' in value &&
    Number.isSafeInteger(value.seq)
  )
    return { type: 'terminalsEnded', seq: value.seq as number }
  return undefined
}
