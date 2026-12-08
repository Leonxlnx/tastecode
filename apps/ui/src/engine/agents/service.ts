/**
 * The `agents.*` messages (the window's Settings › Agents, the sidebar's card, the model
 * picker's providers), answered from TasteCode's server. Owned by the agents half of the
 * engine; until it's written nothing is answered, so the window shows its "not known yet".
 */
import type { AgentsClientMessage, Connection, Emit, RosterStore } from '../core/types'

export function createAgentsService(_deps: {
  connection: Connection
  roster: RosterStore
  emit: Emit
}): { handle(message: AgentsClientMessage): void } {
  return { handle() {} }
}
