/**
 * Settings › Devices: checks and agents run on your computers, and what others may run on this
 * one. Built from Settings' own sheets, rows, forms and tray, as Phone and Schedules are:
 *
 * - This computer: one switch for whether others reach it, off until it is turned on. While it is
 *   on the tray makes a code for one more, and below stands where it works
 *   (WhereItWorks.tsx, as in Phone). It is reached at every private address it has; one chosen by
 *   hand in an earlier version stays that one until it is let go of here. The code is held by the
 *   open page only, and goes once the device it was for is linked.
 * - Linked to this computer, and what is shared with each (DevicesShare.tsx). A new link comes
 *   with no permission.
 * - Computers you can use: linked with a code made there, each with what it offers, or why it
 *   can't be reached. The server lists this one among them once it has something to run; it
 *   has its own part above and nothing to link or forget, so it is left out here.
 *   The tray also says how a computer without a screen is set up (HeadlessSetup.tsx).
 * - On each of those that lets this one control it: what is set up there, to run, add to and
 *   remove from here (HeadlessHost.tsx).
 * - On this computer: what your own workflows can run here (DevicesLocal.tsx). It needs neither
 *   hosting nor a linked device, and is shared with none.
 *
 * Workflows and runs follow (features/fleet). The server keeps all of it (features/fleet/store).
 */
import { useEffect, useState } from 'react'
import type { FleetShare, FleetState } from '@harness/contracts'
import { useNow } from '../agents'
import { copyText } from '../clipboard'
import { Fold, FoldEach } from '../Fold'
import { Gliding } from '../Gliding'
import { FleetJobs } from '../features/fleet/FleetJobs'
import { FleetWorkflows } from '../features/fleet/FleetWorkflows'
import { fleetAction, useFleet } from '../features/fleet/store'
import { lastSeen } from '../features/phone/phone'
import { host } from '../host'
import { CopyIcon, PlusIcon, RefreshIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { PRODUCT_NAME } from '../product'
import { Heading, PageTop, Toggle } from '../Settings'
import { Tip } from '../Tip'
import { Acts } from './Acts'
import { LocalActions } from './DevicesLocal'
import { Issue, KIND_NAME, LOCAL, platformName, useFleetDo, type FleetPeer } from './DevicesParts'
import { Shares } from './DevicesShare'
import { useEscapeCloses } from './escape'
import { AddRow, Form, Line } from './Form'
import { HeadlessHost } from './HeadlessHost'
import { HeadlessSetup } from './HeadlessSetup'
import { SettingRow } from './parts'
import { DeviceIcon, PinIcon } from './RowIcons'
import { WhereItWorks } from './WhereItWorks'
import '../styles/features/device-settings.css'

const DEFAULT_PORT = 4319
/** Tailscale's own range (100.64.0.0/10), and this computer's address to itself. */
const tailnet = (address: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)
const loopback = (address: string) => address === '::1' || address.startsWith('127.')
const COPIED_MS = 1600
/** The row for a code made on another computer, which that one's card names. */
const ENTER_CODE = 'Enter a code from another computer'
/** How long the server takes a code (DEVICE_INVITE_TTL_MS of its device-link.ts). */
const CODE_MINUTES = 10
/** How long the first answer may take before the page offers to ask again. */
const SLOW_MS = 6000

export function Devices() {
  const fleet = useFleet()
  const refresh = useFleetDo()
  const [sharing, setSharing] = useState<{ peerId?: string } | null>(null)
  if (!host.engine)
    return (
      <>
        <Heading title="This computer" />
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
      <PageTop title="This computer">
        <button
          className="yl-tool yl-set__spin"
          aria-label="Check again"
          data-spinning={refresh.busy ? '' : undefined}
          disabled={refresh.busy !== null}
          onClick={() => refresh.run({ op: 'refresh' })}
        >
          <RefreshIcon />
          <Tip label="Check again" end />
        </button>
      </PageTop>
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
          {/* Nothing to see or to share before the first one is linked. */}
          {(incoming.length > 0 || shared) && (
            <>
              <Heading title="Linked to this computer" />
              <div className="yl-set__sheet">
                <div className="yl-set__card">
                  <Fold>
                    {incoming.length === 0 && (
                      <p className="yl-set__loading">No computer is linked yet.</p>
                    )}
                  </Fold>
                  <FoldEach items={incoming} keyOf={(peer) => peer.id}>
                    {(peer) => (
                      <PeerRow
                        peer={peer}
                        shares={fleet.shares.filter((share) => share.peerId === peer.id)}
                        onShare={() => setSharing({ peerId: peer.id })}
                      />
                    )}
                  </FoldEach>
                </div>
              </div>
              <Shares fleet={fleet} asked={sharing} onAsk={setSharing} />
            </>
          )}
          <Heading title="Computers you can use" />
          <p className="yl-set__hint">
            On the other computer, open this page, turn it on there and make a code. Then enter it
            here.
          </p>
          <div className="yl-set__sheet f-dev-tray">
            <div className="yl-set__card">
              <FoldEach items={outgoing} keyOf={(peer) => peer.id}>
                {(peer) => <PeerRow peer={peer} />}
              </FoldEach>
            </div>
            <LinkForm none={outgoing.length === 0} />
            <HeadlessSetup />
          </div>
          {outgoing.map(
            (peer) =>
              peer.host && (
                <HeadlessHost key={peer.id} fleet={fleet} peer={peer} host={peer.host} />
              ),
          )}
          <LocalActions fleet={fleet} />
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
        Looking for your computers…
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
  // The switch moves when pressed; the server's word follows.
  const on = busy === 'listen' ? true : busy === 'disable' ? false : fleet.enabled
  const everywhere = () =>
    run({
      op: 'listen',
      address: fleet.address || '127.0.0.1',
      port: fleet.port || DEFAULT_PORT,
      auto: true,
    })
  const problem = error || fleet.error || issue
  return (
    <>
      <Gliding className="yl-set__sheet" of={[fleet.enabled, fleet.auto, problem].join(' ')}>
        <div className="yl-set__card" inert={busy !== null}>
          <Toggle
            icon={<DeviceIcon />}
            label="Let your other computers use this one"
            detail={
              on
                ? `They see it as ${fleet.name}, and can only run what you share with them`
                : 'They can run only what you share with them. While this is off, none can reach it'
            }
            on={on}
            onChange={(next) => (next ? everywhere() : run({ op: 'disable' }))}
          />
          {fleet.enabled && !fleet.auto && (
            <SettingRow
              icon={<PinIcon />}
              label={`Only reached at ${fleet.address}`}
              info={
                loopback(fleet.address)
                  ? 'No other computer can use this address'
                  : 'Your other computers lose it when this address changes'
              }
            >
              <button className="yl-set__btn" onClick={everywhere}>
                Use every network
              </button>
            </SettingRow>
          )}
          <Issue text={problem} alone />
        </div>
        {fleet.enabled && <Invite fleet={fleet} />}
      </Gliding>
      {fleet.enabled && fleet.auto && (
        <WhereItWorks
          near={fleet.addresses.some((one) => !tailnet(one) && !loopback(one))}
          away={fleet.addresses.some(tailnet)}
          other="the other computer"
          asks
        />
      )}
    </>
  )
}

/** One linking of a device to this one: linked again, it is the same device, but later. */
const linking = (peer: FleetPeer) =>
  peer.direction === 'incoming' ? `${peer.id} ${peer.linkedAt ?? ''}` : ''

function Invite({ fleet }: { fleet: FleetState }) {
  const { busy, error, run, fail } = useFleetDo()
  /** The code, only ever here, with what was linked before it. */
  const [invite, setInvite] = useState<{
    code: string
    before: string[]
    /** When it ends, and the addresses it carries. */
    until: number
    at: string
  } | null>(null)
  const at = fleet.auto ? fleet.addresses.join(' ') : ''
  const [news, setNews] = useState('')
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const joined =
    invite &&
    fleet.peers.find(
      (peer) => peer.direction === 'incoming' && !invite.before.includes(linking(peer)),
    )
  if (joined) {
    setInvite(null)
    setNews(`Linked with ${joined.name}`)
  }
  useEffect(() => {
    if (!invite) return
    const timer = window.setTimeout(() => {
      setInvite(null)
      setNews('The code expired')
    }, invite.until - Date.now())
    return () => window.clearTimeout(timer)
  }, [invite])
  // An address came or went while the code is shown: the server makes the same code with today's.
  useEffect(() => {
    if (!invite || at === '' || invite.at === at) return
    setInvite({ ...invite, at })
    void fleetAction({ op: 'invite', again: true }).then(
      ({ code }) => setInvite((now) => now && { ...now, code: code ?? now.code }),
      // The one shown still works at the addresses that stayed.
      () => {},
    )
  }, [invite, at])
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
              if (answer.code)
                setInvite({
                  code: answer.code,
                  before: answer.state.peers.map(linking),
                  until: Date.now() + CODE_MINUTES * 60_000,
                  at,
                })
              else fail('No code came back. Try again.')
            })
          }}
        >
          <span className="yl-set__icon">{busy ? <RunningIcon kind="chase" /> : <PlusIcon />}</span>
          {busy ? 'Making a code…' : 'Make a code for another computer'}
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
      <p className="yl-ghsign__lead">Link another computer to this one</p>
      <ol className="f-where-steps">
        <li>Open {PRODUCT_NAME} on the other computer</li>
        <li>Go to Settings, Devices, and choose {ENTER_CODE}</li>
        <li>Paste this code there</li>
      </ol>
      <code className="f-dev-code">{code}</code>
      <p className="yl-set__about">
        It works once, for {CODE_MINUTES} minutes. Keep it to yourself: whoever has it can link. A
        linked computer can run nothing here until you share something with it.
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
        <span>Waiting for the other computer</span>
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
          <span className="yl-set__name" title={peer.name}>
            {peer.name}
          </span>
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
          {/* A word stays whole beside a long name; a reason gives way to it, but its Offline. */}
          <span
            className="yl-set__state f-dev-state"
            data-whole={peer.online || !peer.error || open || undefined}
            title={state}
          >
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
                {peer.lastSeen !== undefined &&
                  `${/[.!?]$/.test(peer.error ?? '.') ? '' : '.'} ${seen}.`}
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
                  : 'It shares nothing with this computer yet.'}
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
              <Acts at="asks">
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
              </Acts>
            ) : (
              <Acts at="acts">
                {onShare && (
                  <button className="yl-set__btn" onClick={onShare}>
                    Share with it…
                  </button>
                )}
                <button className="yl-set__btn" onClick={() => setAsking(true)}>
                  Forget
                </button>
              </Acts>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function LinkForm({ none }: { none: boolean }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  useEscapeCloses(open, close)
  return (
    <AddRow label={ENTER_CODE} end={none && 'None yet'} open={open} onOpen={() => setOpen(true)}>
      <LinkFields onDone={close} />
    </AddRow>
  )
}

/** A code is a secret: closing the form lets go of it and of what was wrong with it, as a link
    that worked does. */
function LinkFields({ onDone }: { onDone: () => void }) {
  const { busy, error, run } = useFleetDo()
  const [code, setCode] = useState('')
  return (
    <Form
      name={ENTER_CODE}
      verb="Link"
      ok={code.trim() !== ''}
      busy={busy !== null}
      error={error}
      note="This doesn’t let the other computer run anything here."
      onSubmit={() => run({ op: 'pair', code: code.trim() }, onDone)}
      onCancel={onDone}
    >
      <Line
        label="Code from the other computer"
        value={code}
        placeholder="Paste it here"
        mono
        focus
        onChange={setCode}
      />
    </Form>
  )
}
