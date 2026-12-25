/**
 * Devices: the right panel's Simulator tool off macOS, where the desktop host's own iOS
 * simulators don't apply. It lists the simulators and emulators TasteCode's server runs
 * (Android on every system; iOS needs a Mac with Xcode, and the list says so), each with its
 * system and whether it's running, and starts or shuts one down. Starting one attaches it to
 * the chat on screen, so the chat's agent can use it too; a device the agent opens comes up
 * first, marked as the agent's. With the server's devices off it offers to turn them on;
 * with none yet it says where they come from.
 *
 * Its look is the Background tasks list's: two-line rows on the white card, the name over a
 * quieter line, the action at the row's end. Styles: styles/features/browser.css.
 */
import { useEffect, useRef, type RefObject } from 'react'
import type { Device, DevicesState } from '@yolren/contracts'
import { Flipping } from '../Flipping'
import { Fold } from '../Fold'
import { PRODUCT_NAME } from '../product'
import { PowerIcon, RefreshIcon, RunningIcon, SimulatorIcon } from '../icons'
import type { PaneProps } from '../RightPanel'
import {
  letAgentsUseDevices,
  refreshDevices,
  setUpDevices,
  startDevice,
  stopDevice,
  systemOf,
  useDevices,
  useOpenedDevice,
} from './server-devices'
import { Empty, PaneHead, Tool } from './parts'
import '../styles/features/browser.css'

export function DevicesPane({ active }: PaneProps) {
  const devices = useDevices()
  const opened = useOpenedDevice()
  const list = useRef<HTMLDivElement>(null)

  // Looked at again each time the tool comes up: a device made elsewhere shows up.
  useEffect(() => {
    if (active && devices.on) refreshDevices()
  }, [active, devices.on])

  // The device the agent opened, brought into view: before the rows glide to their new order.
  const bring = () => {
    if (!opened) return
    list.current
      ?.querySelector(`[data-device="${CSS.escape(opened)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  const running = devices.devices.filter((device) => device.running).length
  const reading = devices.busy?.includes('read') ?? false

  return (
    <>
      <PaneHead
        title="Simulator"
        detail={devices.on && running > 0 ? `${running} running` : undefined}
      >
        {devices.on && (
          <Tool label="Check again" disabled={reading} onClick={refreshDevices}>
            <span className="f-browser-spin" data-spinning={reading || undefined}>
              <RefreshIcon />
            </span>
          </Tool>
        )}
      </PaneHead>
      <div className="yl-pane__body">
        <Body devices={devices} opened={opened} list={list} onSettle={bring} />
      </div>
    </>
  )
}

function Body({
  devices,
  opened,
  list,
  onSettle,
}: {
  devices: DevicesState
  opened: string | null
  list: RefObject<HTMLDivElement | null>
  /** The rows stand in a new order, nothing gliding yet. */
  onSettle: () => void
}) {
  if (!devices.known) return null
  if (!devices.available && devices.failed)
    return (
      <Empty
        key="failed"
        title="Couldn’t read the devices"
        detail={devices.failed.error}
        action={{ label: 'Try again', icon: <RefreshIcon />, onClick: refreshDevices }}
      />
    )
  if (!devices.available)
    return (
      <Empty
        key="none"
        title="No simulators here"
        detail={`This ${PRODUCT_NAME} server can’t run simulators or emulators.`}
      />
    )
  if (!devices.on)
    return (
      <Empty
        key="off"
        title="Simulators are off"
        detail="Turn them on to run Android emulators here, for you and the agent."
        action={{ label: 'Turn on', icon: <PowerIcon />, onClick: setUpDevices }}
      />
    )
  if (devices.hub?.state === 'failed')
    return (
      <Empty
        key="hub"
        title="The simulators didn’t start"
        detail={devices.hub.detail ?? 'Try again in a moment.'}
        action={{ label: 'Try again', icon: <RefreshIcon />, onClick: refreshDevices }}
      />
    )
  const android = devices.platforms.find((one) => one.platform === 'android')
  const ios = devices.platforms.find((one) => one.platform === 'ios')
  const order = (a: Device, b: Device) =>
    Number(b.id === opened) - Number(a.id === opened) || Number(b.running) - Number(a.running)
  const sorted = [...devices.devices].sort(order)
  if (sorted.length === 0)
    return (
      <Empty
        key={devices.hub ? 'looking' : 'empty'}
        title={devices.hub ? 'Looking for devices…' : 'No devices yet'}
        detail={
          android?.available === false
            ? (android.reason ?? 'Android emulators need the Android SDK.')
            : 'Make an Android virtual device in Android Studio’s Device Manager, then check again.'
        }
        {...(devices.hub
          ? {}
          : { action: { label: 'Check again', icon: <RefreshIcon />, onClick: refreshDevices } })}
      />
    )
  return (
    <div className="f-browser-devices" ref={list}>
      <Flipping
        className="f-browser-devices__rows"
        of={[opened, ...sorted.map((device) => device.id)].join(' ')}
        onSettle={onSettle}
      >
        {sorted.map((device) => (
          <DeviceRow key={device.id} device={device} first={device.id === opened} />
        ))}
      </Flipping>
      <button
        className="f-browser-devices__agents yl-hov"
        role="switch"
        aria-checked={devices.agents}
        disabled={devices.busy?.includes('agents')}
        onClick={() => letAgentsUseDevices(!devices.agents)}
      >
        <span className="f-browser-devices__words">
          <span className="f-browser-devices__label">Agents can use them</span>
          <span className="f-browser-devices__about">
            Start, look at and tap a device, in chats started from now on
          </span>
        </span>
        <span className="yl-switch" data-on={devices.agents ? '' : undefined} aria-hidden />
      </button>
      <Fold>
        {ios?.available === false && (
          <p className="f-browser-devices__note">
            {ios.reason ?? 'The iOS Simulator needs a Mac with Xcode.'}
          </p>
        )}
      </Fold>
      <Fold>
        {devices.failed && (
          <p className="f-browser-devices__error" role="alert">
            {devices.failed.error}
          </p>
        )}
      </Fold>
    </div>
  )
}

function DeviceRow({ device, first }: { device: Device; first: boolean }) {
  const { doing, failed } = device
  const state =
    doing === 'start'
      ? 'Starting…'
      : doing === 'stop'
        ? 'Shutting down…'
        : device.running
          ? 'Running'
          : 'Off'
  return (
    <div
      className="f-browser-device"
      data-device={device.id}
      data-flip={device.id}
      data-running={device.running || undefined}
      data-on={first || undefined}
    >
      <div className="f-browser-device__row">
        <span className="yl-row__icon f-browser-device__icon">
          {doing ? <RunningIcon kind="chase" /> : <SimulatorIcon />}
        </span>
        <span className="f-browser-device__text">
          <span className="f-browser-device__name">{device.name}</span>
          <span className="f-browser-device__meta">
            <span>
              {[systemOf(device), device.physical ? 'On a cable' : '', state]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {device.agent && (
              <span className="f-browser-device__agent yl-arrive">Opened by the agent</span>
            )}
          </span>
        </span>
        <button
          className="yl-textbtn f-browser-device__go"
          disabled={doing !== undefined}
          onClick={() => (device.running ? stopDevice(device.id) : startDevice(device.id))}
        >
          {device.running ? 'Shut down' : 'Start'}
        </button>
      </div>
      <Fold>
        {failed && (
          <p className="f-browser-devices__error" role="alert">
            {failed}
          </p>
        )}
      </Fold>
    </div>
  )
}
