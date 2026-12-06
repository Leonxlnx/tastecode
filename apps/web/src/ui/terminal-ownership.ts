import { createWorkspaceLeases } from './workspace-ownership.js'

export const acquireTerminalLease = createWorkspaceLeases((transport, terminalId) =>
  transport.request('terminal.close', { terminalId }),
)
