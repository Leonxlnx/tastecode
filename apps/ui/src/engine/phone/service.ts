/**
 * The window's `phone.*` messages (Settings › Phone), answered from TasteCode's server:
 * whether phones may connect and where they reach this computer, a one-time pairing code,
 * and the paired phones, kept live by the server's `phone.changed` push and told to the
 * window whole (`phone.state`) on every change.
 *
 * It behaves as the classic client's Settings › Phone did (apps/web `PhoneSettings.tsx`):
 * a phone that appears as the one new device since the last word is the phone that has just
 * paired; a code goes when the server's word no longer has it open. Two things the classic
 * left out: a code that runs out says so (`expired`), and a code another window replaced is
 * dropped here instead of being shown dead. A code carries this computer's addresses: when one
 * comes or goes while it is shown (Wi-Fi joined, Tailscale signed in) it is made anew in place. After an ask that fails, how phone access stands
 * is read again, because the server may have changed part of it (asking for a code turns
 * access on before it can fail).
 */
import type { ClientMessage, PhoneState } from '@yolren/contracts'
import type { PhoneAccessStatus, ServerPairing } from '../core/dev-phone'
import type { Connection, Emit } from '../core/types'

export type PhoneClientMessage = Extract<ClientMessage, { type: `phone.${string}` }>

/** A code the server closes this close to its end ran out (its own timer closes it then). */
const EXPIRY_SLACK_MS = 2_000

const hostsOf = (status: PhoneAccessStatus) => status.addresses.map(({ host }) => host).join(' ')

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createPhoneService(deps: {
  connection: Connection
  emit: Emit
  now?: () => number
}): { handle(message: PhoneClientMessage): void } {
  const { connection, emit } = deps
  const now = deps.now ?? Date.now
  let status: PhoneAccessStatus | undefined
  let pairing: ServerPairing | undefined
  /** The addresses the shown code carries, and whether one with today's is being made. */
  let carries = ''
  let renewing = false
  let expiry: ReturnType<typeof setTimeout> | undefined
  let paired: string | undefined
  let expired = false
  let busy: PhoneState['busy']
  let failed: PhoneState['failed']
  /** The phones of the last word, to tell the one that has just paired. Unset before the
      first word: nothing has just paired then. */
  let known: ReadonlySet<string> | undefined
  let watching = false
  let queued = false

  const stateOf = (): PhoneState => {
    const extras = {
      ...(busy ? { busy } : {}),
      ...(failed ? { failed } : {}),
      ...(paired !== undefined ? { paired } : {}),
      ...(expired ? { expired } : {}),
    }
    if (!status) {
      return {
        known: false,
        available: false,
        enabled: false,
        listening: false,
        serverName: '',
        port: 0,
        addresses: [],
        devices: [],
        ...extras,
      }
    }
    return {
      known: true,
      // A server from before the flag offered phone access everywhere.
      available: status.available !== false,
      enabled: status.enabled,
      listening: status.listening,
      serverName: status.serverName,
      port: status.port,
      addresses: status.addresses.map(({ host, kind }) => ({ host, kind })),
      devices: status.devices.map(
        ({ id, name, pairedAt, lastSeenAt, connected, removalNote, path }) => ({
          ...(path && connected ? { path } : {}),
          ...(removalNote ? { removalNote } : {}),
          id,
          name,
          pairedAt,
          ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
          connected,
        }),
      ),
      ...(pairing ? { pairing: { uri: pairing.uri, expiresAt: pairing.expiresAt } } : {}),
      ...(status.enabled && status.error ? { error: status.error } : {}),
      ...extras,
    }
  }

  /** Tells the window, once for however many changes came together. */
  const say = () => {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      emit({ type: 'phone.state', phone: stateOf() })
    })
  }

  const closePairing = () => {
    clearTimeout(expiry)
    expiry = undefined
    pairing = undefined
  }

  /** The server's word on how phone access stands: an answer or a push. */
  const accept = (next: PhoneAccessStatus) => {
    let justPaired = false
    if (known) {
      const before = known
      const added = next.devices.find((device) => !before.has(device.id))
      if (added && before.size + 1 === next.devices.length) {
        paired = added.name
        expired = false
        justPaired = true
      }
    }
    known = new Set(next.devices.map((device) => device.id))
    // This window's code isn't the open one any more: a phone paired with it, it ran out,
    // it was cancelled, access went off, or another window opened a newer one.
    // While it is made anew, the next one's end is told before the code itself is here.
    const open = next.pairingExpiresAt !== undefined
    if (pairing && next.pairingExpiresAt !== pairing.expiresAt && !(renewing && open)) {
      const ranOut = now() >= pairing.expiresAt - EXPIRY_SLACK_MS
      if (!justPaired && busy?.action !== 'cancel' && ranOut) expired = true
      closePairing()
    }
    status = next
    say()
    if (pairing && next.addresses.length > 0 && hostsOf(next) !== carries) renew()
  }

  /** The same code with today's addresses. The server keeps taking the one that was shown, so a
      phone that has just read it still pairs; where this fails, that one stays on screen. */
  const renew = () => {
    if (renewing || busy) return
    renewing = true
    connection.request('phone.startPairing', {}).then(
      ({ status: next, pairing: code }) => {
        renewing = false
        // Used or cancelled in the meantime: nobody is waiting for another one.
        if (!pairing) return void connection.request('phone.cancelPairing', {}).then(accept, read)
        open(code, next)
        accept(next)
      },
      () => {
        renewing = false
        carries = status ? hostsOf(status) : ''
        read()
      },
    )
  }

  const read = () => {
    connection.request('phone.status', {}).then(
      (next) => {
        if (failed?.action === 'read') failed = undefined
        accept(next)
      },
      (error: unknown) => {
        // Kept as it was: the last word stays on screen while the server can't be asked.
        if (!status) failed = { action: 'read', error: message(error) }
        say()
      },
    )
  }

  /** Runs one ask: what's under way while it runs, why it didn't happen if it fails. */
  const act = (doing: NonNullable<PhoneState['busy']>, run: () => Promise<void>) => {
    busy = doing
    failed = undefined
    say()
    run().then(
      () => {
        if (busy === doing) busy = undefined
        say()
      },
      (error: unknown) => {
        if (busy === doing) busy = undefined
        failed = {
          action: doing.action,
          error: message(error),
          ...(doing.device !== undefined ? { device: doing.device } : {}),
        }
        say()
        read()
      },
    )
  }

  const open = (code: ServerPairing, next: PhoneAccessStatus) => {
    closePairing()
    pairing = code
    carries = hostsOf(next)
    expiry = setTimeout(
      () => {
        if (pairing !== code) return
        closePairing()
        expired = true
        say()
      },
      Math.max(0, code.expiresAt - now()),
    )
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('phone.changed', accept)
  connection.onResync(() => {
    if (watching) read()
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'phone.watch':
          if (watching) return say()
          watching = true
          say()
          read()
          return
        case 'phone.enable':
          return act({ action: message.on ? 'enable' : 'disable' }, async () => {
            accept(await connection.request('phone.setEnabled', { enabled: message.on }))
          })
        case 'phone.pair':
          paired = undefined
          expired = false
          return act({ action: 'pair' }, async () => {
            const { status: next, pairing: code } = await connection.request(
              'phone.startPairing',
              {},
            )
            accept(next)
            open(code, next)
          })
        case 'phone.cancel':
          return act({ action: 'cancel' }, async () => {
            const next = await connection.request('phone.cancelPairing', {})
            closePairing()
            accept(next)
          })
        case 'phone.remove':
          return act({ action: 'remove', device: message.device }, async () => {
            const next = await connection.request('phone.removeDevice', {
              deviceId: message.device,
            })
            if (next.removalWarning) failed = { action: 'remove', error: next.removalWarning }
            accept(next)
          })
      }
    },
  }
}
