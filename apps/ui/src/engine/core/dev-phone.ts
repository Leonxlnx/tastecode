/**
 * TasteCode's server protocol for phone access (`phone.*` and the `phone.changed` push), as
 * the engine's phone service (`engine/phone`) uses it. With `dev.ts` the only place the
 * phone half reaches into `@harness/contracts`, so a move of the server's shapes changes
 * this file and the service.
 */
export type { PhoneAccessStatus, PhonePairing as ServerPairing } from '@harness/contracts'
