/** What Settings › Devices' parts share: one request at a time with its error, and small pieces. */
import { useState } from 'react'
import type { FleetAction, FleetAnswer, FleetState } from '@harness/contracts'
import { fleetAction } from '../features/fleet/store'
import { Fold } from '../Fold'

export type FleetPeer = FleetState['peers'][number]

/** This computer among the devices work is sent to (the server's name for it). What is set up
    for it is only ever started from here: it is never paired, reached over a network or shared. */
export const LOCAL = 'local'

/** Sends a part's requests: which one is under way, and why the last one didn't work. */
export function useFleetDo() {
  const [busy, setBusy] = useState<FleetAction['op'] | null>(null)
  const [error, setError] = useState('')
  const run = (action: FleetAction, done?: (answer: FleetAnswer) => void) => {
    setBusy(action.op)
    setError('')
    void fleetAction(action).then(
      (answer) => {
        setBusy(null)
        done?.(answer)
      },
      (failure: unknown) => {
        setBusy(null)
        setError((failure instanceof Error && failure.message) || 'That didn’t work. Try again.')
      },
    )
  }
  return { busy, error, run, fail: setError }
}

/** Why something didn't happen. `alone`: in a card, lined up with its rows. */
export function Issue({ text, alone }: { text: string | undefined; alone?: boolean }) {
  return (
    <Fold>
      {text && (
        <p
          className="yl-set__note yl-set__note--error f-dev-issue"
          data-alone={alone || undefined}
          role="alert"
        >
          {text}
        </p>
      )}
    </Fold>
  )
}

/** A program and its arguments, each on its own, so a space inside one is seen as part of it. */
export function Command({ executable, args }: { executable: string; args: string[] }) {
  return (
    <span className="f-dev-cmd" role="group" aria-label="Command">
      {[executable, ...args].map((part, at) => (
        <code key={at}>{part}</code>
      ))}
    </span>
  )
}

export const KIND_NAME = { check: 'Check', agent: 'Agent' } as const

const PLATFORM: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
export const platformName = (platform: string | undefined) =>
  platform === undefined ? '' : (PLATFORM[platform] ?? platform)

/** Where a device is reached; an IPv6 address goes in brackets before its port. */
export const reachedAt = (address: string, port: number) =>
  `${address.includes(':') ? `[${address}]` : address}:${port}`
