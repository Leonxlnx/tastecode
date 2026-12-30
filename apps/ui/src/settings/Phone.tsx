/**
 * Settings › Phone: using the app from an iPhone. Three groups, built from Settings' own
 * sheets, rows and tray:
 *
 * - Paired phones, first, since pairing is what people come for. With no phone yet it is one
 *   row: it turns phone access on and unfolds the code where it stands. The moment a phone
 *   pairs, the code gives way to its name; one that runs out offers a new one in its place.
 * - Phone access: the switch, to turn it off again. Only a press may enable access or ask for
 *   a pairing link; opening this page never does.
 * - Reach: only what the server knows (its addresses, whether it listens). A phone being able
 *   to connect can't be checked from here, so the page doesn't claim it.
 *
 * The state is the engine's (features/phone/phone.ts). Phone is in some builds only: until the
 * server says this one has it, Settings leaves the page out. Styles: styles/features/phone.css.
 */
import { Fold } from '../Fold'
import { Gliding } from '../Gliding'
import { useEffect, useMemo, useState } from 'react'
import type { PhoneAddress, PhoneDevice, PhonePairing, PhoneState } from '@yolren/contracts'
import { useNow } from '../agents'
import { ago } from '../when'
import {
  cancelPairing,
  lastSeen,
  pairPhone,
  removePhone,
  setPhoneAccess,
  timeLeft,
  usePhone,
} from '../features/phone/phone'
import { modulePixels, qrPath } from '../features/phone/qr'
import { CopyIcon, GlobeIcon, PlusIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { WINDOWS } from '../system'
import { PRODUCT_NAME } from '../product'
import { Heading, PageTop, Toggle } from '../Settings'
import { Acts } from './Acts'
import { useEscapeCloses } from './escape'
import { SettingRow, Sign } from './parts'
import { HandsetIcon } from './RowIcons'
import '../styles/features/phone.css'
import { copyText } from '../clipboard'

/** How long "Copied" stays before the button reads "Copy link" again. */
const COPIED_MS = 1600

const KIND: Record<PhoneAddress['kind'], string> = {
  hostname: 'Local name',
  lan: 'Wi-Fi / LAN',
  tailscale: 'Tailscale',
}

export function Phone() {
  const phone = usePhone()
  if (!phone.known) {
    return (
      <>
        <PageTop title="Phone access" />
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
        <PageTop title="Phone access" />
        <p className="yl-set__hint">Phone access isn’t part of this build.</p>
      </>
    )
  }
  return (
    <>
      <PageTop title="Phone access" />
      <Phones phone={phone} />
      <Access phone={phone} />
      {(phone.enabled || phone.devices.length > 0) && <Reach phone={phone} />}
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
  const issue = failed ?? (phone.failed?.error === phone.error ? undefined : phone.error)
  return (
    <>
      <Gliding className="yl-set__sheet" of={issue ?? ''}>
        <div className="yl-set__card" inert={!!phone.busy}>
          <Toggle
            icon={<HandsetIcon />}
            label="Use your chats on your iPhone"
            detail="End-to-end encrypted over your local network or Tailscale"
            on={on}
            onChange={setPhoneAccess}
          />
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

function Reach({ phone }: { phone: PhoneState }) {
  // The server only lists addresses while listening. An empty list while off
  // says nothing about which networks this computer is on.
  const localName = phone.addresses.find(({ kind }) => kind === 'hostname')?.host
  return (
    <>
      <Heading title="Reach" />
      <p className="yl-set__hint">
        Keep {PRODUCT_NAME} open. Your phone cannot reach a sleeping computer. {PRODUCT_NAME}{' '}
        prevents idle sleep while an agent works.{' '}
        {!WINDOWS && 'If the firewall asks, allow incoming connections for Syntax.'}
        {WINDOWS && ` Allow ${PRODUCT_NAME} through Windows Firewall.`}
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="f-phone-reach" data-big="">
            <Sign>
              <GlobeIcon />
            </Sign>
            <span className="yl-set__words">
              <span className="yl-set__label">
                {phone.listening
                  ? `Listening on port ${phone.port}`
                  : phone.enabled
                    ? 'Not listening'
                    : 'Phone access is off'}
              </span>
              <span className="yl-set__about">
                Use the same Wi-Fi. Away from home, use Tailscale on both devices.
              </span>
            </span>
            {phone.listening && (
              <span className="f-phone-hosts">
                {localName && (
                  <span className="f-phone-host">
                    <span>{KIND.hostname}</span>
                    <code>{localName}</code>
                  </span>
                )}
                {(['lan', 'tailscale'] as const).map((kind) => (
                  <span key={kind} className="f-phone-host">
                    <span>{KIND[kind]}</span>
                    <code>
                      {phone.addresses
                        .filter((address) => address.kind === kind)
                        .map(({ host }) => host)
                        .join(', ') || 'None found'}
                    </code>
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

/* ---------- Paired phones ---------- */

function Phones({ phone }: { phone: PhoneState }) {
  const now = useNow()
  const making = phone.busy?.action === 'pair'
  const failed =
    phone.failed?.action === 'pair' ||
    phone.failed?.action === 'cancel' ||
    (phone.failed?.action === 'remove' &&
      !phone.devices.some((device) => device.id === phone.failed?.device))
      ? phone.failed.error
      : undefined
  const hasPhones = phone.devices.length > 0
  const news =
    hasPhones && phone.paired
      ? `Paired with ${phone.paired}`
      : phone.expired
        ? 'The code expired'
        : ''
  return (
    <>
      {hasPhones && <Heading title="Paired phones" />}
      <Gliding
        className="yl-set__sheet"
        of={[phone.devices.map((one) => one.id), phone.pairing ? 'code' : 'add', failed].join(' ')}
      >
        <div className="yl-set__card">
          {hasPhones
            ? phone.devices.map((device) => (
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
            : !phone.pairing && (
                <SettingRow
                  icon={<HandsetIcon />}
                  label="Pair your iPhone"
                  info={
                    phone.enabled
                      ? `Scan a code with ${PRODUCT_NAME} on it, and your chats are there`
                      : 'Turns on phone access and shows a code to scan'
                  }
                >
                  {!making && news && (
                    <span className="yl-set__about" role="status" key={news}>
                      {news}
                    </span>
                  )}
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    disabled={!!phone.busy}
                    onClick={pairPhone}
                  >
                    {making ? 'Making a code…' : phone.expired ? 'Get a new code' : 'Show code'}
                  </button>
                </SettingRow>
              )}
        </div>
        {phone.pairing ? (
          <Code
            pairing={phone.pairing}
            serverName={phone.serverName}
            cancelling={phone.busy?.action === 'cancel'}
          />
        ) : !hasPhones ? null : (
          <button className="yl-set__add" disabled={!!phone.busy} onClick={pairPhone}>
            <span className="yl-set__icon">
              {making ? <RunningIcon kind="chase" /> : <PlusIcon />}
            </span>
            {making
              ? 'Making a code…'
              : phone.expired
                ? 'Get a new code'
                : hasPhones
                  ? 'Pair another phone'
                  : 'Pair a phone'}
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

/** A field that came where its button was. One function for good: a new one would be called again,
    and take the keyboard from Save, each time the phones are read. */
function takeKeyboard(input: HTMLInputElement | null) {
  if (!input) return
  input.focus({ preventScroll: true })
  input.select()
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
  const storageKey = 'phone.label.' + device.id
  const [label, setLabel] = useState(() => localStorage.getItem(storageKey) ?? '')
  const [editing, setEditing] = useState(false)
  // Escape closes what the row asks first, not the whole of Settings.
  useEscapeCloses(asking || editing, () => {
    setAsking(false)
    setEditing(false)
  })
  const name = label || device.name
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setAsking(false)
            setEditing(false)
          }}
        >
          <span
            className="yl-set__icon yl-set__status"
            data-status={device.connected ? 'connected' : undefined}
          >
            <span className="yl-set__dot" />
          </span>
          <span className="yl-set__name" title={name}>
            {name}
          </span>
          <span className="yl-set__state">
            {device.connected
              ? device.path === 'tailscale'
                ? 'Connected · Tailscale'
                : device.path === 'lan'
                  ? 'Connected · Local network'
                  : 'Connected'
              : lastSeen(device.lastSeenAt, now)}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note">Paired {ago(device.pairedAt, now)}</p>
            <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
            {editing && !removing ? (
              <Acts at="again">
                <form
                  className="yl-set__ask"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const value = String(new FormData(event.currentTarget).get('name') ?? '').trim()
                    if (value) localStorage.setItem(storageKey, value)
                    else localStorage.removeItem(storageKey)
                    setLabel(value)
                    setEditing(false)
                  }}
                >
                  <input
                    className="f-phone-name"
                    name="name"
                    aria-label="Phone name on this computer"
                    maxLength={80}
                    defaultValue={label}
                    placeholder={device.name}
                    ref={takeKeyboard}
                  />
                  <button className="yl-set__btn" type="button" onClick={() => setEditing(false)}>
                    Cancel
                  </button>
                  <button className="yl-set__btn" type="submit">
                    Save
                  </button>
                </form>
              </Acts>
            ) : asking || removing ? (
              <Acts at="asks">
                <span className="f-phone-confirm">
                  Remove {name}? It has to pair again to reach this computer. {device.removalNote}
                </span>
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
              </Acts>
            ) : (
              <Acts at="acts">
                <button className="yl-set__btn" onClick={() => setEditing(true)}>
                  Rename
                </button>
                <button className="yl-set__btn" onClick={() => setAsking(true)}>
                  Remove
                </button>
              </Acts>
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
  const qr = useMemo(() => qrPath(pairing.uri), [pairing.uri])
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
        <p className="yl-ghsign__lead">Open Syntax on your iPhone and tap Scan Code</p>
        <p className="f-phone-about">
          Pair with <b>{serverName}</b>. Or choose Copy link and paste it under Other Ways on your
          iPhone with Universal Clipboard. Keep the code and link private.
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
            Expires in <span className="f-phone-left">{timeLeft(pairing.expiresAt, now)}</span>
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
