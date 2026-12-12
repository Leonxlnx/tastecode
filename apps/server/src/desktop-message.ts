/**
 * Messages the desktop process sends this server over its private channel (the utility
 * process's parent port, or Node IPC in the legacy launch). Nothing else can reach it.
 */
export type DesktopMessage = 'shutdown' | 'stopComputerUse'

/** The desktop's message, or undefined for anything else: exactly `{ type }`, nothing more. */
export function desktopMessage(value: unknown): DesktopMessage | undefined {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Reflect.ownKeys(value).length !== 1 ||
    !Object.hasOwn(value, 'type') ||
    !('type' in value)
  )
    return undefined
  if (value.type === 'harness:shutdown') return 'shutdown'
  // The desktop's stop key, or its main window closing.
  if (value.type === 'harness:stopComputerUse') return 'stopComputerUse'
  return undefined
}
