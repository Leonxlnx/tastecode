/**
 * Settings › Phone: using TasteCode from an iPhone. Two groups, built from Settings' own
 * sheets, rows and tray:
 *
 * - Phone access: on or off (a setting's switch) and, while phones can connect, where they
 *   reach this computer; why they can't, when they can't.
 * - Paired phones: each phone a row with its state at the end (Connected, or when it was
 *   last seen), opening downwards to when it paired and Remove, asked first in place. The
 *   tray's "Pair a phone" unfolds the pairing code where it stands, as GitHub's sign-in
 *   code does: the QR code in ink on its white square, what to do beside it, Copy link,
 *   Cancel and the time it has left. The moment a phone pairs, the code gives way to its
 *   name; a code that runs out says so.
 *
 * The state is the engine's (features/phone/phone.ts), which answers from TasteCode's
 * server with the classic client's behaviour. Phone is in some builds only: until the
 * server says this one has it, `PhoneNavIcon` marks Settings' nav row and the stylesheet
 * leaves the row out. Styles: styles/features/phone.css.
 */
import { Fold } from '../Fold'
import { Gliding } from '../Gliding'
import { useEffect, useState } from 'react'
import type { PhoneAddress, PhoneDevice, PhonePairing, PhoneState } from '@yolren/contracts'
import { useNow } from '../agents'
import {
  cancelPairing,
  lastSeen,
  pairedOn,
  pairPhone,
  removePhone,
  setPhoneAccess,
  timeLeft,
  usePhone,
} from '../features/phone/phone'
import { modulePixels, qrPath } from '../features/phone/qr'
import { CopyIcon, PlusIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { PRODUCT_NAME } from '../product'
import { Heading, Toggle } from '../Settings'
import '../styles/features/phone.css'
import { copyText } from '../clipboard'

const MAC = navigator.userAgent.includes('Mac')

/** How long "Copied" stays before the button reads "Copy link" again. */
const COPIED_MS = 1600

const KIND: Record<PhoneAddress['kind'], string> = {
  hostname: 'Local name',
  lan: 'Wi-Fi',
  tailscale: 'Tailscale',
}

/** Phone, in Settings' sections: a phone, solid, its home bar cut out. Marks its row
    `data-hidden` while this build has no phone access (or it isn't known yet). */
export function PhoneNavIcon() {
  const { available } = usePhone()
  return <PhoneIcon hidden={!available} />
}

function PhoneIcon({ size = 16, hidden = false }: { size?: number; hidden?: boolean }) {
  return (
    <svg
      className="nd-icon f-phone-icon"
      data-hidden={hidden || undefined}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <path
        fillRule="evenodd"
        d="M6.25 1.25h3.5a2.5 2.5 0 0 1 2.5 2.5v8.5a2.5 2.5 0 0 1-2.5 2.5h-3.5a2.5 2.5 0 0 1-2.5-2.5v-8.5a2.5 2.5 0 0 1 2.5-2.5ZM7.4 11.6h1.2a.65.65 0 0 1 0 1.3H7.4a.65.65 0 0 1 0-1.3Z"
      />
    </svg>
  )
}

export function Phone() {
  const phone = usePhone()
  if (!phone.known) {
    return (
      <>
        <Heading title="Phone access" />
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            {phone.failed ? (
              <p className="f-phone-issue" data-alone="" role="alert">
                {phone.failed.error}
              </p>
            ) : (
              <p className="yl-set__loading">
                <RunningIcon kind="chase" />
                Looking for phone access…
              </p>
            )}
          </div>
        </div>
      </>
    )
  }
  if (!phone.available) {
    return (
      <>
        <Heading title="Phone access" />
        <p className="yl-set__hint">Phone access isn’t part of this build.</p>
      </>
    )
  }
  return (
    <>
      <Access phone={phone} />
      <Phones phone={phone} />
    </>
  )
}

/* ---------- Phone access ---------- */

function Access({ phone }: { phone: PhoneState }) {
  const action = phone.busy?.action
  // The switch moves when pressed; the server's word follows.
  const on = action === 'enable' ? true : action === 'disable' ? false : phone.enabled
  const failed =
    phone.failed?.action === 'enable' || phone.failed?.action === 'disable'
      ? phone.failed.error
      : undefined
  const issue = phone.error ?? failed
  return (
    <>
      <Heading title="Phone access" />
      <p className="yl-set__hint">
        Use {PRODUCT_NAME} from your iPhone. Agents keep running here; the phone follows the same
        chats, models and access levels, live.
      </p>
      <Gliding
        className="yl-set__sheet"
        of={`${phone.enabled} ${phone.addresses.length} ${issue ?? ''}`}
      >
        <div className="yl-set__card">
          <Toggle
            label="Phone access"
            detail="Phones reach this computer over Wi-Fi or Tailscale, end-to-end encrypted, never through a server"
            on={on}
            onChange={setPhoneAccess}
          />
          {phone.enabled && phone.addresses.length > 0 && (
            <div className="f-phone-reach">
              <span className="yl-set__words">
                <span className="yl-set__label">Reachable at</span>
                <span className="yl-set__about">Port {phone.port}</span>
              </span>
              <span className="f-phone-hosts">
                {phone.addresses.map((address) => (
                  <span key={address.host} className="f-phone-host">
                    <span>{KIND[address.kind]}</span>
                    <code>{address.host}</code>
                  </span>
                ))}
              </span>
            </div>
          )}
          {issue && (
            <p className="f-phone-issue" role="alert">
              {issue}
            </p>
          )}
        </div>
      </Gliding>
    </>
  )
}

/* ---------- Paired phones ---------- */

function Phones({ phone }: { phone: PhoneState }) {
  const now = useNow()
  const making = phone.busy?.action === 'pair'
  const failed =
    phone.failed?.action === 'pair' || phone.failed?.action === 'cancel'
      ? phone.failed.error
      : undefined
  const news = phone.paired
    ? `Paired with ${phone.paired}`
    : phone.expired
      ? 'The code expired'
      : ''
  return (
    <>
      <Heading title="Paired phones" />
      <p className="yl-set__hint">
        Open {PRODUCT_NAME} on your iPhone and scan the code shown here, or copy its link and paste
        it in the app. One code pairs one phone.
      </p>
      <Gliding
        className="yl-set__sheet"
        of={[phone.devices.map((one) => one.id), phone.pairing ? 'code' : 'add', failed].join(' ')}
      >
        <div className="yl-set__card">
          {phone.devices.length === 0 ? (
            <p className="yl-set__loading">No phone is paired yet.</p>
          ) : (
            phone.devices.map((device) => (
              <PhoneRow
                key={device.id}
                device={device}
                now={now}
                removing={phone.busy?.action === 'remove' && phone.busy.device === device.id}
                error={
                  phone.failed?.action === 'remove' && phone.failed.device === device.id
                    ? phone.failed.error
                    : undefined
                }
              />
            ))
          )}
        </div>
        {phone.pairing ? (
          <Code
            pairing={phone.pairing}
            serverName={phone.serverName}
            cancelling={phone.busy?.action === 'cancel'}
          />
        ) : (
          <button className="yl-set__add" disabled={making} onClick={pairPhone}>
            <span className="yl-set__icon">
              {making ? <RunningIcon kind="chase" /> : <PlusIcon />}
            </span>
            {making ? 'Making a code…' : phone.paired ? 'Pair another phone' : 'Pair a phone'}
            {!making && news && (
              <span className="yl-set__end" role="status" key={news}>
                {news}
              </span>
            )}
          </button>
        )}
        {failed && (
          <p className="f-phone-issue" data-tray="" role="alert">
            {failed}
          </p>
        )}
      </Gliding>
    </>
  )
}

function PhoneRow({
  device,
  now,
  removing,
  error,
}: {
  device: PhoneDevice
  now: number
  removing: boolean
  error: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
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
            data-status={device.connected ? 'connected' : undefined}
          >
            <span className="yl-set__dot" />
          </span>
          <span className="yl-set__name">{device.name}</span>
          <span className="yl-set__state">
            {device.connected ? 'Connected' : lastSeen(device.lastSeenAt, now)}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note">Paired {pairedOn(device.pairedAt)}</p>
            <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
            {asking || removing ? (
              <div className="yl-set__ask">
                <span>Remove {device.name}? It has to pair again to reach this computer.</span>
                <button
                  className="yl-set__btn"
                  disabled={removing}
                  onClick={() => setAsking(false)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={removing}
                  onClick={() => removePhone(device.id)}
                >
                  {removing && <RunningIcon kind="chase" />}
                  Remove
                </button>
              </div>
            ) : (
              <div className="yl-set__ask">
                <button className="yl-set__btn" onClick={() => setAsking(true)}>
                  Remove
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---------- The pairing code ---------- */

function Code({
  pairing,
  serverName,
  cancelling,
}: {
  pairing: PhonePairing
  serverName: string
  cancelling: boolean
}) {
  const qr = qrPath(pairing.uri)
  const pixels = modulePixels(qr.size) * qr.size
  const now = useNow(1_000)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (copy !== 'copied') return
    const timer = window.setTimeout(() => setCopy('idle'), COPIED_MS)
    return () => window.clearTimeout(timer)
  }, [copy])

  const copyLink = () => {
    copyText(pairing.uri).then(
      () => setCopy('copied'),
      () => setCopy('failed'),
    )
  }

  return (
    <div className="f-phone-code">
      <svg
        className="f-phone-qr"
        width={pixels}
        height={pixels}
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        role="img"
        aria-label={`Pairing code for ${PRODUCT_NAME} on your iPhone`}
        shapeRendering="crispEdges"
      >
        <rect width={qr.size} height={qr.size} fill="#fff" />
        <path className="f-phone-qr__ink" d={qr.d} />
      </svg>
      <div className="f-phone-words">
        <p className="yl-ghsign__lead">Scan with {PRODUCT_NAME} on your iPhone</p>
        <p className="f-phone-about">
          The phone pairs with <b>{serverName}</b> and remembers it. No camera at hand? Copy the
          link and paste it in the app
          {MAC ? '; Universal Clipboard or AirDrop take it to the phone' : ''}. Anyone who gets the
          code or the link in the next minutes can pair, so keep both to yourself.
        </p>
        <div className="yl-ghsign__acts">
          <button className="yl-np__btn" data-ink="" disabled={cancelling} onClick={copyLink}>
            <CopyIcon size={14} />
            {copy === 'copied' ? 'Copied' : 'Copy link'}
          </button>
          <button
            className="yl-np__btn yl-ghsign__quiet yl-hov"
            disabled={cancelling}
            onClick={cancelPairing}
          >
            Cancel
          </button>
        </div>
        <p className="yl-ghsign__wait">
          <RunningIcon kind="chase" />
          <span>
            Waiting for your phone · expires in{' '}
            <span className="f-phone-left">{timeLeft(pairing.expiresAt, now)}</span>
          </span>
        </p>
        {copy === 'failed' && (
          <p className="f-phone-issue" data-alone="" role="alert">
            The link couldn’t be copied.
          </p>
        )}
      </div>
    </div>
  )
}
