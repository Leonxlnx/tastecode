/**
 * Settings › Devices: checks and agents run on your computers, and what others may run on this
 * one. Built from Settings' own sheets, rows, forms and tray, as Phone and Schedules are:
 *
 * - This device: its name and whether others reach it. Hosting is off until an address and a
 *   port are chosen; while it is on the tray makes a code for one more device. The code is held
 *   by the open page only, and goes once the device it was for is linked.
 * - On this device: what your own workflows can run here (DevicesLocal.tsx). It needs neither
 *   hosting nor a linked device, and is shared with none.
 * - Linked to this device, and what is shared with each (DevicesShare.tsx). A new link comes
 *   with no permission.
 * - Devices you can use: linked with a code made there, each with what it offers, or why it
 *   can't be reached. The server lists this device among them once it has something to run; it
 *   has its own part above and nothing to link or forget, so it is left out here.
 *   The tray also says how a computer without a screen is set up (HeadlessSetup.tsx).
 * - On each of those that lets this one control it: what is set up there, to run, add to and
 *   remove from here (HeadlessHost.tsx).
 *
 * Workflows and runs follow (features/fleet). The server keeps all of it (features/fleet/store).
 */
import { useEffect, useState } from 'react'
import type { FleetShare, FleetState } from '@harness/contracts'
import { useNow } from '../agents'
import { copyText } from '../clipboard'
import { FleetJobs } from '../features/fleet/FleetJobs'
import { FleetWorkflows } from '../features/fleet/FleetWorkflows'
import { useFleet } from '../features/fleet/store'
import { lastSeen } from '../features/phone/phone'
import { host } from '../host'
import { CopyIcon, PlusIcon, RefreshIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { PRODUCT_NAME } from '../product'
import { Field, Heading } from '../Settings'
import { Tip } from '../Tip'
import { LocalActions } from './DevicesLocal'
import {
  Issue,
  KIND_NAME,
  LOCAL,
  platformName,
  reachedAt,
  SelectField,
  useFleetDo,
  type FleetPeer,
} from './DevicesParts'
import { Shares } from './DevicesShare'
import { useEscapeCloses } from './escape'
import { HeadlessHost } from './HeadlessHost'
import { HeadlessSetup } from './HeadlessSetup'
import '../styles/features/device-settings.css'

const DEFAULT_PORT = 4319
const loopback = (address: string) => address === '::1' || address.startsWith('127.')
const localHint =
  'Only this computer can use this address. For another device, choose a LAN or private VPN address.'
const COPIED_MS = 1600
/** How long the server takes a code (DEVICE_INVITE_TTL_MS of its device-link.ts). */
const CODE_MINUTES = 10
/** How long the first answer may take before the page offers to ask again. */
const SLOW_MS = 6000
const AWAKE = `Keep this computer awake and ${PRODUCT_NAME} open to receive work.`

export function Devices() {
  const fleet = useFleet()
  const refresh = useFleetDo()
  const [sharing, setSharing] = useState<{ peerId?: string } | null>(null)
  if (!host.engine)
    return (
      <>
        <Heading title="This device" />
        <p className="yl-set__hint">
          Devices need the app’s server, which this window doesn’t have.
        </p>
      </>
    )
  const incoming = fleet?.peers.filter((peer) => peer.direction === 'incoming') ?? []
  const outgoing =
    fleet?.peers.filter((peer) => peer.direction === 'outgoing' && peer.id !== LOCAL) ?? []
  const shared = fleet?.shares.some((share) => share.peerId !== LOCAL)
  return (
    <>
      <Heading title="This device">
        <button
          className="yl-tool yl-set__spin"
          aria-label="Check devices again"
          data-spinning={refresh.busy ? '' : undefined}
          disabled={refresh.busy !== null}
          onClick={() => refresh.run({ op: 'refresh' })}
        >
          <RefreshIcon />
          <Tip label="Check devices again" end />
        </button>
      </Heading>
      <p className="yl-set__hint">
        Run checks and agents on your other computers, or let those run them here. No computer can
        link to this one until you turn hosting on, and a linked one can run nothing here until you
        share something with it.
      </p>
      {!fleet ? (
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            <LookingForDevices
              error={refresh.error}
              busy={refresh.busy !== null}
              onAgain={() => refresh.run({ op: 'refresh' })}
            />
          </div>
        </div>
      ) : (
        <>
          <ThisDevice fleet={fleet} issue={refresh.error} />
          <LocalActions fleet={fleet} />
          {(fleet.enabled || incoming.length > 0 || shared) && (
            <>
              <Heading title="Linked to this device" />
              <div className="yl-set__sheet">
                <div className="yl-set__card">
                  {incoming.length === 0 ? (
                    <p className="yl-set__loading">No device is linked yet.</p>
                  ) : (
                    incoming.map((peer) => (
                      <PeerRow
                        key={peer.id}
                        peer={peer}
                        shares={fleet.shares.filter((share) => share.peerId === peer.id)}
                        onShare={() => setSharing({ peerId: peer.id })}
                      />
                    ))
                  )}
                </div>
              </div>
              <Shares fleet={fleet} asked={sharing} onAsk={setSharing} />
            </>
          )}
          <Heading title="Devices you can use" />
          <p className="yl-set__hint">
            On the other computer, turn on hosting under Settings, Devices, and make a code with
            Invite a device. Then enter it here.
          </p>
          <div className="yl-set__sheet f-dev-tray">
            <div className="yl-set__card">
              {outgoing.length === 0 ? (
                <p className="yl-set__loading">No device yet.</p>
              ) : (
                outgoing.map((peer) => <PeerRow key={peer.id} peer={peer} />)
              )}
            </div>
            <LinkForm />
            <HeadlessSetup />
          </div>
          {outgoing.map(
            (peer) =>
              peer.host && (
                <HeadlessHost key={peer.id} fleet={fleet} peer={peer} host={peer.host} />
              ),
          )}
          <FleetWorkflows />
          <FleetJobs />
        </>
      )}
    </>
  )
}

function LookingForDevices({
  error,
  busy,
  onAgain,
}: {
  error: string
  busy: boolean
  onAgain: () => void
}) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => window.clearTimeout(timer)
  }, [])
  if (busy || (!error && !slow))
    return (
      <p className="yl-set__loading">
        <RunningIcon kind="chase" />
        Looking for your devices…
      </p>
    )
  return (
    <div className="yl-set__loading" role="alert">
      <span>{error || 'The app’s server hasn’t answered yet.'}</span>
      <button className="yl-set__btn" onClick={onAgain}>
        Try again
      </button>
    </div>
  )
}

/* ---------- This device ---------- */

function ThisDevice({ fleet, issue }: { fleet: FleetState; issue: string }) {
  const { busy, error, run } = useFleetDo()
  const { enabled } = fleet
  return (
    <>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="yl-set__agent">
            <span
              className="yl-set__icon yl-set__status"
              data-status={enabled ? 'connected' : undefined}
            >
              <span className="yl-set__dot" />
            </span>
            <span className="yl-set__agent-name">{fleet.name}</span>
            <span className="yl-set__version">{enabled ? 'Hosting' : 'Not hosting'}</span>
          </div>
          {enabled && (
            <div className="f-dev-reach">
              <span>Reached at</span>
              <code className="yl-set__path">{reachedAt(fleet.address, fleet.port)}</code>
              <button
                className="yl-set__btn"
                disabled={busy !== null}
                onClick={() => run({ op: 'disable' })}
              >
                {busy && <RunningIcon kind="chase" />}
                Stop hosting
              </button>
            </div>
          )}
          {enabled && loopback(fleet.address) && <p className="yl-set__note">{localHint}</p>}
          <Issue text={error || fleet.error || issue} alone />
        </div>
        {enabled ? <Invite fleet={fleet} /> : <HostForm fleet={fleet} />}
      </div>
      {enabled && <p className="yl-set__hint yl-set__hint--after">{AWAKE}</p>}
    </>
  )
}

function HostForm({ fleet }: { fleet: FleetState }) {
  const { busy, error, run } = useFleetDo()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState(fleet.address)
  const [port, setPort] = useState(String(fleet.port || DEFAULT_PORT))
  useEscapeCloses(open, () => setOpen(false))
  const address = fleet.addresses.includes(picked) ? picked : (fleet.addresses[0] ?? '')
  const number = /^\d{1,5}$/.test(port.trim()) ? Number(port) : 0
  const ok = address !== '' && number >= 1 && number <= 65535 && busy === null
  return (
    <>
      <button className="yl-set__add" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="yl-set__icon yl-set__plus" data-open={open || undefined}>
          <PlusIcon />
        </span>
        Host on this device
      </button>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <form
            className="yl-set__form"
            aria-label="Host on this device"
            onSubmit={(e) => {
              e.preventDefault()
              if (ok) run({ op: 'listen', address, port: number })
            }}
          >
            <div className="yl-set__form-row f-dev-fields">
              <SelectField label="Address" value={address} onChange={setPicked}>
                {fleet.addresses.length === 0 && <option value="">No network found</option>}
                {fleet.addresses.map((one) => (
                  <option key={one} value={one}>
                    {one}
                    {loopback(one) ? ' · This computer only' : ''}
                  </option>
                ))}
              </SelectField>
              <Field label="Port" value={port} placeholder={`${DEFAULT_PORT}`} onChange={setPort} />
            </div>
            <p className="yl-set__about f-dev-line">
              {loopback(address)
                ? localHint
                : 'Only devices you invite can connect to this address.'}{' '}
              {AWAKE}
            </p>
            <Issue text={error} />
            <div className="yl-set__form-row yl-set__form-row--foot">
              <span />
              <button
                className="yl-set__btn yl-set__submit"
                data-ink=""
                type="submit"
                disabled={!ok}
              >
                {busy && <RunningIcon kind="chase" />}
                Start hosting
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  )
}

const incomingIds = (fleet: FleetState) =>
  fleet.peers.filter((peer) => peer.direction === 'incoming').map((peer) => peer.id)

function Invite({ fleet }: { fleet: FleetState }) {
  const { busy, error, run, fail } = useFleetDo()
  /** The code, only ever here, with the devices that were linked before it. */
  const [invite, setInvite] = useState<{ code: string; before: string[] } | null>(null)
  const [news, setNews] = useState('')
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const joined =
    invite &&
    fleet.peers.find((peer) => peer.direction === 'incoming' && !invite.before.includes(peer.id))
  if (joined) {
    setInvite(null)
    setNews(`Linked with ${joined.name}`)
  }
  useEffect(() => {
    if (!invite) return
    const timer = window.setTimeout(() => {
      setInvite(null)
      setNews('The code expired')
    }, CODE_MINUTES * 60_000)
    return () => window.clearTimeout(timer)
  }, [invite])
  useEffect(() => {
    if (copy !== 'copied') return
    const timer = window.setTimeout(() => setCopy('idle'), COPIED_MS)
    return () => window.clearTimeout(timer)
  }, [copy])

  if (!invite || joined)
    return (
      <>
        <button
          className="yl-set__add"
          disabled={busy !== null}
          onClick={() => {
            setNews('')
            setCopy('idle')
            run({ op: 'invite' }, (answer) => {
              if (answer.code) setInvite({ code: answer.code, before: incomingIds(answer.state) })
              else fail('No code came back. Try again.')
            })
          }}
        >
          <span className="yl-set__icon">{busy ? <RunningIcon kind="chase" /> : <PlusIcon />}</span>
          {busy ? 'Making a code…' : 'Invite a device'}
          {news && (
            <span className="yl-set__end" role="status">
              {news}
            </span>
          )}
        </button>
        <Issue text={error} />
      </>
    )
  const { code } = invite
  return (
    <div className="f-dev-invite" role="group" aria-label="Invitation code">
      <p className="yl-ghsign__lead">Enter this code on the other device</p>
      <code className="f-dev-code">{code}</code>
      <p className="yl-set__about">
        There, open Settings, Devices, and choose Link to a device. The code works once, for{' '}
        {CODE_MINUTES} minutes. Whoever has it can link, so keep it to yourself. A linked device has
        no permissions until you share something with it.
      </p>
      <div className="yl-ghsign__acts">
        <button
          className="yl-np__btn"
          data-ink=""
          disabled={busy !== null}
          onClick={() => {
            copyText(code).then(
              () => setCopy('copied'),
              () => setCopy('failed'),
            )
          }}
        >
          <CopyIcon size={14} />
          {copy === 'copied' ? 'Copied' : 'Copy code'}
        </button>
        <button
          className="yl-np__btn yl-ghsign__quiet yl-hov"
          disabled={busy !== null}
          onClick={() => run({ op: 'cancelInvite' }, () => setInvite(null))}
        >
          Cancel
        </button>
      </div>
      <p className="yl-ghsign__wait">
        <RunningIcon kind="chase" />
        <span>Waiting for the other device</span>
      </p>
      <Issue text={error || (copy === 'failed' ? 'The code couldn’t be copied.' : '')} />
    </div>
  )
}

/* ---------- Linked devices ---------- */

/** A linked device. `shares` only for one that is linked to this device: what it may run here. */
function PeerRow({
  peer,
  shares,
  onShare,
}: {
  peer: FleetPeer
  shares?: FleetShare[]
  onShare?: () => void
}) {
  const now = useNow()
  const { busy, error, run } = useFleetDo()
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  useEscapeCloses(asking, () => setAsking(false))
  const seen = lastSeen(peer.lastSeen, now)
  // Opened, the row says why in full under it.
  const why = peer.error && !open ? `Offline · ${peer.error}` : peer.error ? 'Offline' : seen
  const state = peer.online ? 'Connected' : why
  const count = (shares ?? peer.targets).length
  // What was set up there from here has its own part of the page.
  const offered = peer.targets.filter((target) => !peer.host || target.projectId === undefined)
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setAsking(false)
          }}
        >
          <span
            className="yl-set__icon yl-set__status"
            data-status={peer.online ? 'connected' : undefined}
          >
            <span className="yl-set__dot" />
          </span>
          <span className="yl-set__name">{peer.name}</span>
          {peer.platform && <span className="yl-set__plan">{platformName(peer.platform)}</span>}
          <span className="yl-set__tag">
            {count > 0
              ? `${count} ${peer.host ? 'set up' : 'shared'}`
              : shares
                ? 'No permissions'
                : peer.host
                  ? 'Nothing set up'
                  : 'Nothing shared'}
          </span>
          <span className="yl-set__state" title={state}>
            <span className="yl-set__state-text">{state}</span>
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            {!peer.online && (
              <p className="yl-set__note">
                {peer.error ??
                  (shares
                    ? 'It isn’t connected right now.'
                    : `It can’t be reached. It may be asleep, or ${
                        peer.host ? 'syntax-host' : PRODUCT_NAME
                      } is closed there.`)}
                {peer.lastSeen !== undefined && ` ${seen}.`}
              </p>
            )}
            {shares ? (
              <p className="yl-set__note">
                {shares.length > 0
                  ? `Can run here: ${shares.map((share) => share.name).join(', ')}.`
                  : 'Can run nothing here until you share a check or an agent with it.'}
              </p>
            ) : offered.length === 0 ? (
              <p className="yl-set__note">
                {peer.host
                  ? `You control it from here, under On ${peer.name}.`
                  : 'It shares nothing with this device yet.'}
              </p>
            ) : (
              <ul className="f-dev-targets" aria-label={`Shared by ${peer.name}`}>
                {offered.map((target) => (
                  <li key={target.id} className="f-dev-target">
                    <span className="f-dev-target__name">{target.name}</span>
                    <span>
                      {KIND_NAME[target.kind]} in {target.project} · up to {target.minutes} min ·{' '}
                      {target.autoApprove ? 'starts by itself' : 'asks there first'}
                    </span>
                    {target.detail && (
                      <span className="f-dev-target__detail" title={target.detail}>
                        {target.detail}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <Issue text={error} />
            {asking || busy ? (
              <div className="yl-set__ask">
                <span>
                  Forget {peer.name}?{' '}
                  {shares
                    ? 'It can no longer run anything here, and needs a new code to link again.'
                    : 'You need a new code from it to link again.'}
                </span>
                <button
                  className="yl-set__btn"
                  disabled={busy !== null}
                  onClick={() => setAsking(false)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={busy !== null}
                  onClick={() => run({ op: 'forget', peerId: peer.id }, () => setAsking(false))}
                >
                  {busy && <RunningIcon kind="chase" />}
                  Forget
                </button>
              </div>
            ) : (
              <div className="yl-set__ask">
                {onShare && (
                  <button className="yl-set__btn" onClick={onShare}>
                    Share with it…
                  </button>
                )}
                <button className="yl-set__btn" onClick={() => setAsking(true)}>
                  Forget
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function LinkForm() {
  const { busy, error, run } = useFleetDo()
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState('')
  // A code is a secret: closing the form lets go of it, as a link that worked does.
  const close = () => {
    setOpen(false)
    setCode('')
  }
  useEscapeCloses(open, close)
  return (
    <>
      <button
        className="yl-set__add"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="yl-set__icon yl-set__plus" data-open={open || undefined}>
          <PlusIcon />
        </span>
        Link to a device
      </button>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <form
            className="yl-set__form"
            aria-label="Link to a device"
            onSubmit={(e) => {
              e.preventDefault()
              if (code.trim() && !busy) run({ op: 'pair', code: code.trim() }, close)
            }}
          >
            <Field
              label="Code from the other device"
              value={code}
              placeholder="Paste it here"
              mono
              focus={open}
              onChange={setCode}
            />
            <Issue text={error} />
            <div className="yl-set__form-row yl-set__form-row--foot">
              <span className="yl-set__about f-dev-line">
                This doesn’t let the other device run anything here.
              </span>
              <button
                className="yl-set__btn yl-set__submit"
                data-ink=""
                type="submit"
                disabled={!code.trim() || busy !== null}
              >
                {busy && <RunningIcon kind="chase" />}
                Link
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  )
}
