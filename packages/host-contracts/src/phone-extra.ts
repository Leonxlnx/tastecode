/**
 * Phone access: pairing an iPhone with TasteCode on this computer and the phones already
 * paired (Settings › Phone). A paired phone is one more client of TasteCode's server, over
 * an end-to-end encrypted link on the local network or a tailnet; the window only shows and
 * changes whether phones may connect, opens a one-time pairing code, and forgets a phone.
 * Answered by the engine from the server (`phone.*` there); the desktop host has no part.
 */

/** Where a phone can reach this computer. `hostname`: its own name on the local network. */
export type PhoneAddress = { host: string; kind: 'lan' | 'tailscale' | 'hostname' }

/** A phone paired with this computer. */
export type PhoneDevice = {
  path?: 'lan' | 'tailscale'
  removalNote?: string
  id: string
  /** What the phone calls itself ("Karol’s iPhone"). */
  name: string
  pairedAt: number
  /** When its last link closed; absent: never seen since it paired. */
  lastSeenAt?: number
  /** At least one link from it is open right now. */
  connected: boolean
}

/** An open pairing code: the link it carries (`tastecode://pair?…`, shown as a QR code and
    copied for a phone that can't scan), and when it stops working. */
export type PhonePairing = { uri: string; expiresAt: number }

/** What's asked of phone access, for what's under way (`busy`) and what didn't happen
    (`failed`). `read`: asking the server how phone access stands. */
export type PhoneAction = 'read' | 'enable' | 'disable' | 'pair' | 'cancel' | 'remove'

/** Phone access as it stands, told whole on every change (`phone.state`). */
export type PhoneState = {
  /** False until the server has said how phone access stands. */
  known: boolean
  /** This build has phone access. False (or not known): Settings leaves Phone out. */
  available: boolean
  /** Turned on: phones may connect. Kept across restarts. */
  enabled: boolean
  /** Phones can connect right now. False while on means `error` says why. */
  listening: boolean
  /** What a phone calls this computer. */
  serverName: string
  /** The port phones connect to. */
  port: number
  /** Where a phone can reach this computer, most specific first (only while listening). */
  addresses: PhoneAddress[]
  devices: PhoneDevice[]
  /** The code this window opened, while it's open. Another window's code isn't shown here:
      only the window that asked has its link. */
  pairing?: PhonePairing
  /** Why phones can't connect while access is on, in the server's words. */
  error?: string
  /** What's being done now; `device` for a phone being removed. */
  busy?: { action: PhoneAction; device?: string }
  /** The last thing asked that didn't happen, and why (the server's words); `device` for a
      phone that couldn't be removed. Cleared by the next thing asked. */
  failed?: { action: PhoneAction; error: string; device?: string }
  /** A phone that has just paired, by name; until a new code is asked for. */
  paired?: string
  /** This window's code ran out with no phone paired; until a new code is asked for. */
  expired?: boolean
}

/** Window → engine. */
export type PhoneClientMessage =
  /** Start hearing about phone access: answered with `phone.state` at once, and again on
      every change, until the window goes. */
  | { type: 'phone.watch' }
  /** Phone access on or off. Off closes every phone's link; paired phones stay paired. */
  | { type: 'phone.enable'; on: boolean }
  /** A one-time pairing code (`PhoneState.pairing`), turning access on if it's off. A new
      code replaces an open one; the first phone that pairs with it closes it. */
  | { type: 'phone.pair' }
  /** Closes the open code. */
  | { type: 'phone.cancel' }
  /** Forgets a phone and closes its links: it has to pair again to connect. */
  | { type: 'phone.remove'; device: string }

/** Engine → window. */
export type PhoneHostMessage = { type: 'phone.state'; phone: PhoneState }
