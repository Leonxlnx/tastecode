/**
 * Settings › Phone: using the app from an iPhone, for somebody who has never heard of any of
 * this. One thing to do at a time, built from Settings' own sheets, rows and tray:
 *
 * - With no phone yet there is one row: it turns phone access on and unfolds the code where it
 *   stands, with the three things to do on the phone. The moment a phone pairs, the code gives
 *   way to its name; one that runs out offers a new one in its place.
 * - The switch comes once there is something to switch off. Only a press may enable access or
 *   ask for a pairing link; opening this page never does.
 * - Where it works, at home and away: whether this computer has an address for each, and the one
 *   thing to do where it has none. An address that comes or goes shows here by itself. The
 *   addresses are the phone's business (they are in the code), so none is written out. A phone
 *   being able to connect can't be checked from here, so the page doesn't claim it.
 *
 * The state is the engine's (features/phone/phone.ts). Until the server
 * says it has phone access, Settings leaves the page out. Styles: styles/features/phone.css.
 */
import { Fold } from '../Fold'
import { Gliding } from '../Gliding'
import { useEffect, useMemo, useState } from 'react'
import type { PhoneDevice, PhonePairing, PhoneState } from '@yolren/contracts'
import { useNow } from '../agents'
import { openLink } from '../chat/store'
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
import { MAC, WINDOWS } from '../system'
import { PRODUCT_NAME } from '../product'
import { Heading, PageTop, Toggle } from '../Settings'
import { Acts } from './Acts'
import { useEscapeCloses } from './escape'
import { Form, InPlace, Title } from './Form'
import { GoRow, SettingRow } from './parts'
import { HandsetIcon, HouseIcon } from './RowIcons'
import '../styles/features/phone.css'
import { copyText } from '../clipboard'

/** How long "Copied" stays before the button reads "Copy link" again. */
const COPIED_MS = 1600

/** Where Tailscale is got for a computer and for a phone. */
const TAILSCALE = 'https://tailscale.com/download'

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
      {(phone.enabled || phone.devices.length > 0) && <Access phone={phone} />}
      {phone.listening && <Where phone={phone} />}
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
            label="Let your iPhone connect"
            detail={
              on ? 'Only phones you have paired, always encrypted' : 'Off. No phone can connect'
            }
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

/* ---------- Where it works ---------- */

function Where({ phone }: { phone: PhoneState }) {
  const home = phone.addresses.some(({ kind }) => kind === 'lan')
  const away = phone.addresses.some(({ kind }) => kind === 'tailscale')
  return (
    <>
      <Heading title="Where it works" />
      <Gliding className="yl-set__sheet" of={away ? 'away' : ''}>
        <div className="yl-set__card">
          <SettingRow
            icon={<HouseIcon />}
            label="At home"
            info={
              home
                ? 'While your iPhone is on the same Wi-Fi as this computer'
                : 'Connect this computer to your Wi-Fi'
            }
          >
            <span className="f-phone-ready" role="status">
              {home ? 'Ready' : 'No network'}
            </span>
          </SettingRow>
          {away ? (
            <SettingRow
              icon={<GlobeIcon />}
              label="Away from home"
              info="Through Tailscale, by itself. Your iPhone needs it too, with the same account"
            >
              <span className="f-phone-ready" role="status">
                Ready
              </span>
            </SettingRow>
          ) : (
            <GoRow
              icon={<GlobeIcon />}
              label="Away from home"
              about="Get Tailscale on this computer and your iPhone, and sign in to the same account on both"
              name="Get Tailscale, to use your chats away from home"
              out
              onClick={() => openLink(TAILSCALE)}
            />
          )}
        </div>
      </Gliding>
      <p className="yl-set__hint yl-set__hint--after">
        Leave {PRODUCT_NAME} open and this computer awake. While an agent works, it stays awake by
        itself.
      </p>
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
                  label="Use your chats on your iPhone"
                  info={`Scan a code once with ${PRODUCT_NAME} on your iPhone. That’s all`}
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
  const keep = (value: string) => {
    if (value) localStorage.setItem(storageKey, value)
    else localStorage.removeItem(storageKey)
    setLabel(value)
    setEditing(false)
  }
  return (
    <InPlace
      form={
        editing &&
        !removing && (
          <PhoneName
            device={device}
            label={label}
            onSave={keep}
            onCancel={() => setEditing(false)}
          />
        )
      }
    >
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
                    ? 'Connected · Wi-Fi'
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
              {asking || removing ? (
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
    </InPlace>
  )
}

/** What a phone is called here. Without a name it goes by its own. */
function PhoneName({
  device,
  label,
  onSave,
  onCancel,
}: {
  device: PhoneDevice
  label: string
  onSave: (label: string) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(label || device.name)
  return (
    <Form
      name={`Rename ${label || device.name}`}
      verb="Save"
      ok
      note="Only here. The phone keeps its own name."
      onSubmit={() => onSave(name.trim() === device.name ? '' : name.trim())}
      onCancel={onCancel}
    >
      <Title
        label="Phone name on this computer"
        value={name}
        placeholder={device.name}
        max={80}
        focus
        onChange={setName}
      />
    </Form>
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
        <p className="yl-ghsign__lead">Connect your iPhone to {serverName}</p>
        <ol className="f-phone-steps">
          <li>Open {PRODUCT_NAME} on your iPhone</li>
          <li>Tap Scan Code</li>
          <li>Point the camera at this code</li>
        </ol>
        {(WINDOWS || MAC) && (
          <p className="f-phone-about">
            If {WINDOWS ? 'Windows' : 'your Mac'} asks whether {PRODUCT_NAME} may use the network,
            choose Allow.
          </p>
        )}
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
        <p className="f-phone-about">
          No camera? Copy the link and paste it on your iPhone, under Other Ways. Keep both to
          yourself.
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
