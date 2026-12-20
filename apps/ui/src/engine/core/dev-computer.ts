/**
 * TasteCode's server protocol for computer use (`computerUse.*` and the `computerUse.changed`
 * push), as the engine's computer service (`engine/computer`) uses it. The only place the
 * computer half reaches into `@harness/contracts`, so a move of the server's shapes changes
 * this file and the service.
 */
export type { ComputerUseStatus } from '@harness/contracts'
