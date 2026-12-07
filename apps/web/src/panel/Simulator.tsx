/**
 * Simulator: an iOS simulator's screen, live, in the device drawn in CSS. Three of them:
 * an iPhone (an iPhone 17 Pro's proportions: rim and buttons, the glass's black border,
 * the island); an iPad (thin even bezels, its camera on the long edge, or the top on an
 * iPad mini, its buttons turning with it in landscape); and the iPhone Duo, which folds,
 * to Apple's figures (84.1 by 117.8 mm closed, 164.6 by 117.8 open; a titanium frame,
 * Touch ID in the side button): open, its wide inner display with the crease down the
 * middle, the hinge's seam in the rim and the camera under the display; closed, its
 * squat cover display with the camera in a hole, the spine down its left side. Which
 * way it's folded comes from the screen it streams (a wide one is the inner display), and
 * it folds or unfolds between them. The devices are the ones Xcode has (the host asks
 * simctl); pick one from the header's chip, or add an iPhone Duo there when Xcode has
 * one and there's no simulator of it yet (Xcode 27.1 and later). When Xcode has no Duo at
 * all, the list ends with a preview of one: its frame, off, folded and unfolded by a
 * button, nothing to boot. Off, every device's screen offers Boot. Booting it, its screen
 * streams in (the host
 * takes screenshots a few times a second, more while it's touched), lighting up as the
 * first frame lands. The live screen takes the pointer and the keys (SimTouch.tsx): click,
 * drag, scroll and type on it, and Home is in the bar. Open in Simulator brings up Apple's
 * app on it. macOS with Xcode only; elsewhere it says so.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import type { SimAction, SimDevice, SimSettings } from '@yolren/contracts'
import { ChoiceMenu } from '../ChoiceMenu'
import {
  createSimulator,
  listSimulators,
  onSimulatorInputs,
  openSimulator,
  powerSimulator,
  simulatorDo,
  simulatorInput,
  simulatorSettings,
  watchSimulator,
  type Simulators,
} from '../host'
import {
  AppearanceIcon,
  CameraIcon,
  ContrastIcon,
  ExternalIcon,
  FailedIcon,
  FilesIcon,
  GlobeIcon,
  HomeButtonIcon,
  LocationIcon,
  MoreIcon,
  PhotoIcon,
  PlusIcon,
  PowerIcon,
  RecordIcon,
  RunningIcon,
  SimulatorIcon,
  StatusBarIcon,
  TextSizeIcon,
  TrashIcon,
} from '../icons'
import { light } from '../menu'
import { reducedMotion } from '../pages/motion'
import { CheckIcon, ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { Tip } from '../Tip'
import { SimTouch } from './SimTouch'
import { Empty, PaneHead, Tool } from './parts'

const DEVICE_KEY = 'yolren.simulator'
/** How long the Duo takes to fold or unfold: the half swinging over on its hinge, and the
    device growing to the other's size, overlapping. */
const FOLD_MS = 860
const SWING_MS = 600
const SIZE_MS = 560
/** Unfolding, the half swings open while the cover is still shrinking to it. */
const UNFOLD_SWING_AT = 200
const SWING_EASE = 'cubic-bezier(0.62, 0, 0.32, 1)'
const SIZE_EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'

type Kind = 'phone' | 'pad' | 'fold'

/** Listed when Xcode has no iPhone Duo to run or add, so its frame can still be seen. */
const PREVIEW: SimDevice = {
  udid: 'preview:iphone-duo',
  name: 'iPhone Duo',
  runtime: 'Preview',
  state: 'Shutdown',
}
/** The Duo's two displays, width over height, as Xcode 27.1 has them: the cover (1398 by
    2034, squatter than a phone's) and the inner one, opened out wide (2853 by 2007). */
const COVER_RATIO = 1398 / 2034
const INNER_RATIO = 2853 / 2007
/** Wider than the cover display is the inner one (open): between the two, to tell them
    apart however a frame comes. */
const OPEN_ABOVE = 0.695
/** The Xcode that brings the iPhone Duo. */
const DUO_XCODE = 'Xcode 27.1'
/** A notice stays this long, unless the pointer's on it, then goes in this long. */
const NOTICE_MS = 3600
const NOTICE_LEAVE_MS = 160
const SHEET_CLOSE_MS = 100
/** Addresses opened in a device lately, newest first. */
const URLS_KEY = 'yolren.simulator.urls'
const URLS_KEPT = 6
const URLS_SHOWN = 4

function recentUrls(): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(URLS_KEY) ?? '[]') as unknown
    return Array.isArray(all) ? all.filter((one): one is string => typeof one === 'string') : []
  } catch {
    return []
  }
}

function rememberUrl(url: string) {
  try {
    const all = [url, ...recentUrls().filter((one) => one !== url)].slice(0, URLS_KEPT)
    localStorage.setItem(URLS_KEY, JSON.stringify(all))
  } catch {
    // Not kept.
  }
}

/** What just happened, shown over the bar. */
type Notice = {
  title: string
  detail?: string
  icon: ReactNode
  /** A screenshot's picture. */
  thumb?: string
  /** A file it saved, to show in Finder. */
  path?: string
  error?: boolean
  at: number
  leaving?: boolean
}

/** Text sizes, as simctl names them; "large" is iOS's default. */
const TEXT_SIZES = [
  { id: 'extra-small', label: 'Extra small' },
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'large', label: 'Default' },
  { id: 'extra-large', label: 'Large' },
  { id: 'extra-extra-large', label: 'Larger' },
  { id: 'extra-extra-extra-large', label: 'Largest' },
  { id: 'accessibility-medium', label: 'Accessibility 1' },
  { id: 'accessibility-large', label: 'Accessibility 2' },
  { id: 'accessibility-extra-large', label: 'Accessibility 3' },
  { id: 'accessibility-extra-extra-large', label: 'Accessibility 4' },
  { id: 'accessibility-extra-extra-extra-large', label: 'Accessibility 5' },
]

/** Places to pretend to be. */
const PLACES: { id: string; label: string; at?: { lat: number; lon: number } }[] = [
  { id: 'none', label: 'None' },
  { id: 'cupertino', label: 'Cupertino', at: { lat: 37.3349, lon: -122.009 } },
  { id: 'berlin', label: 'Berlin', at: { lat: 52.52, lon: 13.405 } },
  { id: 'london', label: 'London', at: { lat: 51.5072, lon: -0.1276 } },
  { id: 'new-york', label: 'New York', at: { lat: 40.7128, lon: -74.006 } },
  { id: 'tokyo', label: 'Tokyo', at: { lat: 35.6762, lon: 139.6503 } },
  { id: 'sydney', label: 'Sydney', at: { lat: -33.8688, lon: 151.2093 } },
]

/** Files the Photos library takes, by type or name. */
const MEDIA = /^(image|video)\//
const MEDIA_NAME = /\.(png|jpe?g|heic|gif|tiff?|webp|mov|mp4|m4v)$/i

/** Which device to draw, from its name. */
const kindOf = (name: string): Kind =>
  /\bDuo\b|\bFold\b/i.test(name) ? 'fold' : /iPad/i.test(name) ? 'pad' : 'phone'

/** A screen's width over height until a frame says otherwise. */
function ratioOf(name: string, kind: Kind) {
  if (kind === 'fold') return INNER_RATIO
  if (kind === 'pad') return /mini/i.test(name) ? 1488 / 2266 : /11-inch/i.test(name) ? 0.695 : 0.75
  return 1206 / 2622
}

/** Each device's buttons (where they sit is panel.css's, by device and way up). */
const BUTTONS: Record<Kind, string[]> = {
  phone: ['action', 'up', 'down', 'side', 'camera'],
  pad: ['top', 'up', 'down'],
  fold: ['side', 'camera', 'up', 'down'],
}

export function SimulatorPane({ active }: PaneProps) {
  const [sims, setSims] = useState<Simulators | null>(null)
  const [udid, setUdid] = useState<string | null>(() => localStorage.getItem(DEVICE_KEY))
  const [busy, setBusy] = useState<'boot' | 'shutdown' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [frame, setFrame] = useState<{ url: string; ratio: number } | null>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  // The preview Duo's fold, by its button.
  const [unfolded, setUnfolded] = useState(true)
  const chip = useRef<HTMLButtonElement>(null)
  // The device menu hangs from the header's chip, or the one on the screen.
  const [menuFrom, setMenuFrom] = useState<'head' | 'screen'>('head')
  const screenChip = useRef<HTMLButtonElement>(null)
  // The booted device's settings, as last read (and as set from here since).
  const [settings, setSettings] = useState<SimSettings | null>(null)
  // A screen recording: which device, since when, and while it starts or stops.
  const [recording, setRecording] = useState<{
    udid: string
    since: number
    state: 'starting' | 'on' | 'stopping'
  } | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  // The pointer's on the notice: it stays.
  const [noticeHeld, setNoticeHeld] = useState(false)
  // Each screenshot flashes the screen.
  const [flash, setFlash] = useState(0)
  const [more, setMore] = useState<{ fromKeys: boolean } | null>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const [urlSheet, setUrlSheet] = useState<'open' | 'closing' | null>(null)
  /** Erasing all content (asked first in the More menu, which stays open meanwhile). */
  const [erasing, setErasing] = useState(false)
  // Where each device is pretending to be (simctl can't say).
  const [places, setPlaces] = useState<Record<string, string>>({})
  const [dropping, setDropping] = useState(false)
  const mediaInput = useRef<HTMLInputElement>(null)

  const load = async () => {
    const found = await listSimulators()
    setSims(found)
    return found
  }

  useEffect(() => {
    if (active) void load()
  }, [active])

  const found = sims?.devices ?? []
  const hasDuo = [...found, ...(sims?.addable ?? [])].some((one) => kindOf(one.name) === 'fold')
  const devices = found.length && !hasDuo ? [...found, PREVIEW] : found
  const device =
    devices.find((one) => one.udid === udid) ??
    devices.find((one) => one.state === 'Booted') ??
    devices.find((one) => /Pro/.test(one.name)) ??
    devices[0]
  const booted = device?.state === 'Booted'
  const preview = device === PREVIEW

  const pick = (id: string) => {
    setUdid(id)
    setFrame(null)
    setError(null)
    setSettings(null)
    try {
      localStorage.setItem(DEVICE_KEY, id)
    } catch {
      // Not kept.
    }
  }

  // A booted device's screen, while the tool is up: each frame decoded before it's shown,
  // so the screen never blinks, and the last one let go once it's replaced.
  useEffect(() => {
    if (!active || !booted || !device) return
    let shown: string | null = null
    let alive = true
    const stop = watchSimulator(device.udid, (data, mime) => {
      const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }))
      const image = new Image()
      image.src = url
      void image.decode().then(
        () => {
          if (!alive) return URL.revokeObjectURL(url)
          setFrame({ url, ratio: image.naturalWidth / image.naturalHeight })
          if (shown) URL.revokeObjectURL(shown)
          shown = url
        },
        () => URL.revokeObjectURL(url),
      )
    })
    return () => {
      alive = false
      stop()
      if (shown) {
        const last = shown
        // After the screen has let go of it.
        window.setTimeout(() => URL.revokeObjectURL(last), 500)
      }
    }
  }, [active, booted, device?.udid])

  // Its settings, read as it comes up booted.
  useEffect(() => {
    if (!active || !booted || !device) return
    let alive = true
    void simulatorSettings(device.udid).then((read) => {
      if (!alive || !read) return
      setSettings(read)
      if (read.recording)
        setRecording((now) => now ?? { udid: device.udid, since: Date.now(), state: 'on' })
    })
    return () => {
      alive = false
    }
  }, [active, booted, device?.udid])

  // A notice stays a while (longer with the pointer on it), then goes.
  useEffect(() => {
    if (!notice || noticeHeld) return
    const timer = window.setTimeout(
      () =>
        setNotice((now) =>
          now?.at !== notice.at ? now : now.leaving ? null : { ...now, leaving: true },
        ),
      notice.leaving ? NOTICE_LEAVE_MS : NOTICE_MS,
    )
    return () => clearTimeout(timer)
  }, [notice, noticeHeld])

  // A screenshot's picture is let go with its notice.
  const thumb = notice?.thumb
  useEffect(
    () => () => {
      if (thumb) URL.revokeObjectURL(thumb)
    },
    [thumb],
  )

  const say = (title: string, more: Partial<Omit<Notice, 'title' | 'at'>> = {}) => {
    setNoticeHeld(false)
    setNotice({ icon: <CheckIcon size={14} />, ...more, title, at: Date.now() })
  }

  // Input it can't take (this Xcode has nothing to send it through): said once it's tried.
  useEffect(() => {
    if (!device) return
    return onSimulatorInputs(device.udid, (ok, error) => {
      if (!ok) say(error ?? 'It took no input.', { icon: <FailedIcon />, error: true })
    })
  }, [device?.udid])

  const pressHome = () => {
    if (device) simulatorInput(device.udid, { kind: 'button', name: 'home' })
  }

  /** Does something to the device; says so if it fails. */
  const act = async (action: SimAction) => {
    if (!device) return null
    const done = await simulatorDo(device.udid, device.name, action)
    if (!done.ok) say(done.error ?? 'It didn’t respond.', { icon: <FailedIcon />, error: true })
    return done
  }

  const recordingHere = recording && recording.udid === device?.udid ? recording : null

  const shoot = async () => {
    setFlash((n) => n + 1)
    const done = await act({ kind: 'screenshot' })
    if (!done?.ok || !done.path) return
    let copied = false
    let picture: string | undefined
    if (done.data) {
      const png = new Blob([done.data as BlobPart], { type: 'image/png' })
      picture = URL.createObjectURL(png)
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
        copied = true
      } catch {
        // Saved, if not copied.
      }
    }
    say('Screenshot saved', {
      detail: copied ? 'On the Desktop, and copied' : 'On the Desktop',
      icon: <CameraIcon size={14} />,
      path: done.path,
      ...(picture ? { thumb: picture } : {}),
    })
  }

  const stopRecording = async () => {
    if (!device || !recordingHere || recordingHere.state !== 'on') return
    setRecording({ ...recordingHere, state: 'stopping' })
    const done = await act({ kind: 'record', on: false })
    setRecording(null)
    if (done?.ok && done.path)
      say('Recording saved', {
        detail: 'On the Desktop',
        icon: <RecordIcon size={14} />,
        path: done.path,
      })
  }

  const toggleRecording = async () => {
    if (!device) return
    if (recordingHere) return stopRecording()
    setRecording({ udid: device.udid, since: Date.now(), state: 'starting' })
    const done = await act({ kind: 'record', on: true })
    setRecording(done?.ok ? { udid: device.udid, since: Date.now(), state: 'on' } : null)
  }

  /** Sets one of its settings at once here, then on the device (read back if that fails). */
  const change = async (next: Partial<SimSettings>, action: SimAction) => {
    if (!device) return
    setSettings((now) => (now ? { ...now, ...next } : now))
    const done = await act(action)
    if (!done?.ok) setSettings(await simulatorSettings(device.udid))
  }

  const dark = settings?.appearance === 'dark'
  const place = (device && places[device.udid]) ?? 'none'

  const openUrl = async (url: string) => {
    closeUrlSheet()
    rememberUrl(url)
    const done = await act({ kind: 'openUrl', url })
    if (done?.ok)
      say('Opened', { detail: url.replace(/^https?:\/\//, ''), icon: <GlobeIcon size={14} /> })
  }

  const closeUrlSheet = () => {
    setUrlSheet((now) => (now === 'open' ? 'closing' : now))
    window.setTimeout(() => setUrlSheet((now) => (now === 'closing' ? null : now)), SHEET_CLOSE_MS)
  }

  const addMedia = async (paths: string[]) => {
    if (!paths.length) return
    const photo = <PhotoIcon size={14} />
    say(paths.length === 1 ? 'Adding to Photos…' : `Adding ${paths.length} to Photos…`, {
      icon: photo,
    })
    const done = await act({ kind: 'addMedia', paths })
    if (done?.ok)
      say(paths.length === 1 ? 'Added to Photos' : `Added ${paths.length} to Photos`, {
        icon: photo,
      })
  }

  /** Dropped files' paths, the ones Photos takes. */
  const mediaPaths = (files: FileList | File[]) =>
    [...files]
      .filter((file) => MEDIA.test(file.type) || MEDIA_NAME.test(file.name))
      .map((file) => window.yolren?.pathForFile(file) ?? '')
      .filter(Boolean)

  const eraseIt = async () => {
    setErasing(true)
    await stopRecording()
    const done = await act({ kind: 'erase' })
    setErasing(false)
    setMore(null)
    setFrame(null)
    await load()
    if (done?.ok)
      say('Erased', { detail: `${device?.name ?? 'It'} is as new`, icon: <TrashIcon size={14} /> })
  }

  const power = async (on: boolean) => {
    if (!device) return
    if (!on) await stopRecording()
    setBusy(on ? 'boot' : 'shutdown')
    setError(null)
    const done = await powerSimulator(device.udid, on)
    if (!done.ok) setError(done.error ?? 'It didn’t respond.')
    if (!on) setFrame(null)
    await load()
    setBusy(null)
  }

  const live = booted && frame && !busy
  const screen = busy === 'boot' || (booted && !frame) ? 'starting' : live ? 'live' : 'off'
  // While it boots, shuts down or waits for its first picture, the off screen stays, its Boot
  // button saying which with a running mark.
  const waiting =
    busy === 'boot'
      ? 'Booting…'
      : busy === 'shutdown'
        ? 'Shutting down…'
        : screen === 'starting'
          ? 'Starting…'
          : undefined
  const kind = device ? kindOf(device.name) : 'phone'
  const ratio = preview
    ? unfolded
      ? ratioOf(PREVIEW.name, 'fold')
      : COVER_RATIO
    : (frame?.ratio ?? (device ? ratioOf(device.name, kind) : 1206 / 2622))
  // The Duo is open when its screen is the wide inner one.
  const open = kind === 'fold' && ratio > OPEN_ABOVE
  const land = ratio > 1

  // Folding or unfolding: played once each time it changes, between the two shapes (the
  // open one's ratio and the closed one's).
  const [was, setWas] = useState({ open, ratio, udid: device?.udid })
  const [morph, setMorph] = useState<Morph | null>(null)
  if (open !== was.open || ratio !== was.ratio || device?.udid !== was.udid) {
    setWas({ open, ratio, udid: device?.udid })
    if (open !== was.open && device?.udid === was.udid && kind === 'fold' && !reducedMotion())
      setMorph({
        to: open ? 'unfold' : 'fold',
        at: Date.now(),
        openRatio: open ? ratio : was.ratio,
        closedRatio: open ? was.ratio : ratio,
      })
    else if (device?.udid !== was.udid) setMorph(null)
  }
  // Where the device and its foot were drawn last, for the fold to start from.
  const stage = useRef<HTMLDivElement>(null)
  const phone = useRef<HTMLDivElement>(null)
  const foot = useRef<HTMLDivElement>(null)
  const drawn = useRef<{ phone: Box; foot: Box } | null>(null)
  // After every change, and whenever the room changes without one (the panel resized).
  useLayoutEffect(() => {
    const area = stage.current
    if (!area) return
    const note = () => {
      if (phone.current && foot.current)
        drawn.current = { phone: boxIn(area, phone.current), foot: boxIn(area, foot.current) }
    }
    note()
    const watch = new ResizeObserver(note)
    watch.observe(area)
    if (phone.current) watch.observe(phone.current)
    return () => watch.disconnect()
  })
  useEffect(() => {
    if (!morph) return
    const timer = window.setTimeout(() => setMorph(null), FOLD_MS)
    return () => clearTimeout(timer)
  }, [morph])

  const add = async (type: { id: string; name: string }) => {
    setBusy('boot')
    setError(null)
    const made = await createSimulator(type.id, type.name)
    if (!made.ok || !made.udid) setError(made.error ?? 'It couldn’t be added.')
    await load()
    if (made.udid) pick(made.udid)
    setBusy(null)
  }

  return (
    <>
      <PaneHead
        title="iOS Simulator"
        detail={
          device && (
            <button
              ref={chip}
              className="yl-chip"
              aria-haspopup="menu"
              aria-expanded={!!menu && menuFrom === 'head'}
              onClick={(e) => {
                setMenuFrom('head')
                setMenu(menu ? null : { fromKeys: e.detail === 0 })
              }}
            >
              {device.name}
              <ChevronIcon size={12} className="yl-chip__chevron" />
            </button>
          )
        }
      >
        {device && (
          <>
            <Tool
              label={booted ? 'Shut down' : 'Boot'}
              disabled={!!busy || preview}
              pressed={booted}
              onClick={() => void power(!booted)}
            >
              <PowerIcon />
            </Tool>
            <Tool
              label="Open in Simulator"
              disabled={!booted}
              onClick={() => openSimulator(device.udid)}
            >
              <ExternalIcon />
            </Tool>
          </>
        )}
      </PaneHead>
      <div className="yl-pane__body yl-sim">
        {sims === null ? null : !sims.available || !device ? (
          <Empty
            title={sims.available ? 'No simulators' : 'The iOS Simulator needs Xcode'}
            detail={
              sims.available
                ? 'Add one in Xcode, under Window › Devices and Simulators.'
                : 'It runs on a Mac with Xcode installed.'
            }
          />
        ) : (
          <div
            ref={stage}
            className="yl-sim__stage"
            style={{ '--ratio': ratio } as CSSProperties}
            onDragOver={(e) => {
              const types = e.dataTransfer.types
              if (!live || !(types.includes('Files') || types.includes('text/uri-list'))) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              if (!dropping) setDropping(true)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
            }}
            onDrop={(e) => {
              if (!live) return
              e.preventDefault()
              setDropping(false)
              const paths = mediaPaths(e.dataTransfer.files)
              if (paths.length) return void addMedia(paths)
              const url = e.dataTransfer.getData('text/uri-list').split('\n')[0]?.trim()
              if (url && !url.startsWith('file:')) void openUrl(url)
              else if (e.dataTransfer.files.length)
                say('Photos takes pictures and videos', { icon: <PhotoIcon size={14} /> })
            }}
          >
            <Device
              ref={phone}
              key={device.udid}
              kind={kind}
              open={open}
              land={land}
              camera={kind === 'pad' ? (/mini/i.test(device.name) ? 'short' : 'long') : undefined}
              screen={screen}
              name={device.name}
              frame={screen === 'live' ? frame?.url : undefined}
              morphing={!!morph}
              dropping={dropping}
            >
              {(preview || screen !== 'live') && (
                <OffScreen
                  device={device}
                  preview={preview}
                  waiting={waiting}
                  chip={screenChip}
                  menuOpen={!!menu && menuFrom === 'screen'}
                  onDevice={(fromKeys) => {
                    setMenuFrom('screen')
                    setMenu(menu ? null : { fromKeys })
                  }}
                  onBoot={() => void power(true)}
                />
              )}
              {live && !preview && <SimTouch udid={device.udid} onHome={pressHome} />}
              {flash > 0 && <span key={flash} className="yl-phone__flash" aria-hidden />}
              {dropping && (
                <span className="yl-phone__drop" aria-hidden>
                  <PhotoIcon size={18} />
                  Add to Photos
                </span>
              )}
            </Device>
            {morph && (
              <Fold
                key={morph.at}
                morph={morph}
                name={device.name}
                frame={screen === 'live' ? frame?.url : undefined}
                off={<OffScreen device={device} preview={preview} still />}
                stage={stage}
                phone={phone}
                foot={foot}
                from={drawn}
              />
            )}
            <div ref={foot} className="yl-sim__foot">
              {preview ? (
                <div className="yl-sim__bar" role="toolbar" aria-label="Preview">
                  <button className="yl-sim__answer" onClick={() => setUnfolded(!open)}>
                    {open ? 'Fold' : 'Unfold'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="yl-sim__bar" role="toolbar" aria-label="Simulator">
                    <BarTool label="Home" keys="⇧⌘H" disabled={!live} onClick={pressHome}>
                      <HomeButtonIcon />
                    </BarTool>
                    <BarTool label="Screenshot" disabled={!live} onClick={() => void shoot()}>
                      <CameraIcon />
                    </BarTool>
                    <BarTool
                      label={recordingHere ? 'Stop recording' : 'Record the screen'}
                      disabled={!live || (!!recordingHere && recordingHere.state !== 'on')}
                      pressed={!!recordingHere}
                      lit={!!recordingHere}
                      onClick={() => void toggleRecording()}
                    >
                      <RecordIcon on={!!recordingHere} />
                    </BarTool>
                    {/* While it records, its time opens out beside it. */}
                    <span
                      className="yl-sim__rec"
                      data-shown={recordingHere ? '' : undefined}
                      role="timer"
                      aria-label="Recording time"
                    >
                      <span className="yl-sim__rec-in">
                        {recordingHere?.state === 'on' ? (
                          <Clock since={recordingHere.since} />
                        ) : recordingHere?.state === 'stopping' ? (
                          'Saving'
                        ) : (
                          '0:00'
                        )}
                      </span>
                    </span>
                    <BarTool
                      label={dark ? 'Light appearance' : 'Dark appearance'}
                      disabled={!live || !settings?.appearance}
                      pressed={dark}
                      onClick={() =>
                        void change(
                          { appearance: dark ? 'light' : 'dark' },
                          { kind: 'appearance', value: dark ? 'light' : 'dark' },
                        )
                      }
                    >
                      <AppearanceIcon />
                    </BarTool>
                    <BarTool
                      label="Open a URL"
                      disabled={!live}
                      lit={urlSheet === 'open'}
                      onClick={() => (urlSheet === 'open' ? closeUrlSheet() : setUrlSheet('open'))}
                    >
                      <GlobeIcon />
                    </BarTool>
                    <span className="yl-sim__sep" aria-hidden />
                    <BarTool
                      ref={moreButton}
                      label="More"
                      disabled={!live}
                      lit={!!more}
                      onClick={(e) => setMore(more ? null : { fromKeys: e.detail === 0 })}
                    >
                      <MoreIcon />
                    </BarTool>
                  </div>
                  <div className="yl-sim__line">
                    {error ? (
                      <span className="yl-sim__error">{error}</span>
                    ) : (
                      <span className="yl-sim__live" key={live ? 'live' : 'off'}>
                        {live
                          ? `${device.runtime} · Click and type on the screen, or drop photos or a link`
                          : device.runtime}
                      </span>
                    )}
                  </div>
                </>
              )}
              {urlSheet && (
                <UrlSheet
                  closing={urlSheet === 'closing'}
                  onOpen={(url) => void openUrl(url)}
                  onClose={closeUrlSheet}
                />
              )}
              {notice && !urlSheet && (
                <SimNotice
                  key={notice.at}
                  notice={notice}
                  onHold={(held) => {
                    setNoticeHeld(held)
                    if (held && notice.leaving) setNotice({ ...notice, leaving: false })
                  }}
                />
              )}
            </div>
            <input
              ref={mediaInput}
              type="file"
              accept="image/*,video/*"
              multiple
              hidden
              onChange={(e) => {
                const paths = mediaPaths(e.target.files ?? [])
                e.target.value = ''
                void addMedia(paths)
              }}
            />
          </div>
        )}
      </div>
      {device && (
        <ChoiceMenu
          open={!!menu}
          fromKeys={menu?.fromKeys ?? false}
          anchor={menuFrom === 'screen' ? screenChip : chip}
          centred={menuFrom === 'screen'}
          label="Device"
          width={264}
          search="Find a device"
          twoLine
          choices={devices.map((one) => ({
            id: one.udid,
            label: one.name,
            detail:
              one === PREVIEW
                ? 'Preview · not in your Xcode yet'
                : `${one.runtime}${one.state === 'Booted' ? ' · Booted' : ''}`,
            icon: <SimulatorIcon />,
          }))}
          value={device.udid}
          actions={(sims?.addable ?? []).map((type) => ({
            id: `add-${type.id}`,
            label: `Add ${type.name}`,
            icon: <PlusIcon />,
            onSelect: () => void add(type),
          }))}
          onPick={pick}
          onClose={(returnFocus) => {
            setMenu(null)
            if (returnFocus)
              (menuFrom === 'screen' ? screenChip : chip).current?.focus({ preventScroll: true })
          }}
        />
      )}
      {device && !preview && (
        <ChoiceMenu
          open={!!more}
          fromKeys={more?.fromKeys ?? false}
          anchor={moreButton}
          label="More"
          width={256}
          iconMid={14}
          choices={[
            {
              id: 'status-bar',
              label: 'Clean status bar',
              icon: <StatusBarIcon />,
              on: !!settings?.cleanStatusBar,
            },
            {
              id: 'contrast',
              label: 'Increase contrast',
              icon: <ContrastIcon />,
              on: !!settings?.contrast,
            },
            { id: 'media', label: 'Add photos or videos…', icon: <PhotoIcon /> },
          ]}
          value=""
          actions={[
            {
              id: 'text-size',
              label: 'Text size',
              icon: <TextSizeIcon />,
              options: TEXT_SIZES,
              step: true,
              value: settings?.textSize ?? 'large',
              onChange: (size) =>
                void change({ textSize: size }, { kind: 'textSize', value: size }),
            },
            {
              id: 'location',
              label: 'Location',
              icon: <LocationIcon />,
              options: PLACES,
              value: place,
              onChange: (id) => {
                setPlaces((all) => ({ ...all, [device.udid]: id }))
                void act({ kind: 'location', at: PLACES.find((one) => one.id === id)?.at ?? null })
              },
            },
            {
              id: 'erase',
              label: 'Erase all content…',
              icon: <TrashIcon />,
              confirm: {
                detail: 'Its apps, data and settings go, as on a new device. This can’t be undone.',
                verb: 'Erase',
                busy: erasing ? 'Erasing…' : undefined,
              },
              onSelect: () => void eraseIt(),
            },
          ]}
          onPick={(id) => {
            if (id === 'status-bar') {
              const clean = !settings?.cleanStatusBar
              void change({ cleanStatusBar: clean }, { kind: 'statusBar', clean })
            } else if (id === 'contrast') {
              const on = !settings?.contrast
              void change({ contrast: on }, { kind: 'contrast', on })
            } else if (id === 'media') mediaInput.current?.click()
          }}
          onClose={(returnFocus) => {
            setMore(null)
            if (returnFocus) moreButton.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </>
  )
}

/** A tool in the bar under the device: an icon button with its hint over it. */
function BarTool({
  ref,
  label,
  keys,
  disabled,
  pressed,
  lit = false,
  onClick,
  children,
}: {
  ref?: Ref<HTMLButtonElement>
  label: string
  /** Its shortcut while the screen has the keys, for the hint. */
  keys?: string
  disabled?: boolean
  pressed?: boolean
  /** Its card stays on: what it opened is open, or it's recording. */
  lit?: boolean
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  children: ReactNode
}) {
  return (
    <button
      ref={ref}
      className="nd-top__icon yl-tool yl-sim__tool"
      data-lit={lit || undefined}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
      <Tip label={label} {...(keys ? { keys } : {})} above />
    </button>
  )
}

/** Minutes and seconds since `since`, ticking. */
function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return (
    <span className="yl-sim__clock">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  )
}

/** What just happened, as one of the menus' sheets over the bar (the user found a toast
    off-style): on the white card a two-line row, a screenshot's own picture (else the
    icon) with what happened and a quieter line; on the grey tray, Show in Finder for a
    file it saved. The pointer on it keeps it. */
function SimNotice({ notice, onHold }: { notice: Notice; onHold: (held: boolean) => void }) {
  const path = notice.path
  const highlight = useRef<HTMLSpanElement>(null)
  const [lit, setLit] = useState(false)
  const reveal = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => light(highlight.current, lit ? reveal.current : null))
  return (
    <div
      className="yl-dd yl-sim__notice"
      data-side="above"
      data-error={notice.error || undefined}
      data-closing={notice.leaving || undefined}
      role="status"
      onMouseEnter={() => onHold(true)}
      onMouseLeave={() => onHold(false)}
    >
      <div className="yl-dd__card">
        <div className="yl-sim__notice-row">
          {notice.thumb ? (
            <img className="yl-sim__thumb" src={notice.thumb} alt="" draggable={false} />
          ) : (
            <span className="yl-dd__icon">{notice.icon}</span>
          )}
          <span className="yl-dd__text">
            <span className="yl-dd__label">{notice.title}</span>
            {notice.detail && <span className="yl-dd__detail">{notice.detail}</span>}
          </span>
        </div>
      </div>
      {path && window.yolren && (
        <div className="yl-dd__tray">
          <span ref={highlight} className="yl-dd__hl" aria-hidden />
          <div
            ref={reveal}
            className="yl-dd__item"
            role="button"
            tabIndex={0}
            onPointerEnter={() => setLit(true)}
            onPointerLeave={() => setLit(false)}
            onClick={() => window.yolren?.reveal(path)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') window.yolren?.reveal(path)
            }}
          >
            <span className="yl-dd__icon">
              <FilesIcon size={14} />
            </span>
            <span className="yl-dd__label">Show in Finder</span>
          </div>
        </div>
      )}
    </div>
  )
}

/** Open a URL (or a deep link) in the device: the menus' sheet over the bar, its field as
    the model picker's search, the addresses opened lately under it, and the keys in the
    tray. A bare domain gets https; a scheme (myapp://) is kept. */
function UrlSheet({
  closing,
  onOpen,
  onClose,
}: {
  closing: boolean
  onOpen: (url: string) => void
  onClose: () => void
}) {
  const [value, setValue] = useState('')
  const [recent] = useState(recentUrls)
  // The recent address lit by the keys or the pointer; none, the one typed.
  const [lit, setLit] = useState(-1)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const highlight = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    field.current?.focus()
  }, [])
  const text = value.trim()
  const typed = !text ? '' : /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  const shown = recent
    .filter((one) => !text || one.toLowerCase().includes(text.toLowerCase()))
    .slice(0, URLS_SHOWN)
  const current = lit < shown.length ? lit : -1
  const shortly = (url: string) => url.replace(/^https:\/\//, '')

  useLayoutEffect(() => {
    const row =
      current < 0 ? null : list.current?.querySelectorAll<HTMLElement>('[data-row]')[current]
    light(highlight.current, row)
  })

  return (
    <div
      className="yl-dd yl-sim__sheet"
      data-side="above"
      data-closing={closing || undefined}
      role="dialog"
      aria-label="Open a URL"
      onBlur={(e) => {
        if (!document.hasFocus()) return
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose()
      }}
    >
      <div className="yl-dd__card">
        <label className="yl-mp__search">
          <span className="yl-dd__icon">
            <GlobeIcon size={14} />
          </span>
          <input
            ref={field}
            className="yl-mp__input"
            value={value}
            placeholder="A URL or a deep link"
            spellCheck={false}
            role="combobox"
            aria-expanded={shown.length > 0}
            aria-controls="yl-sim-urls"
            aria-activedescendant={current < 0 ? undefined : `yl-sim-url-${current}`}
            onChange={(e) => {
              setValue(e.target.value)
              setLit(-1)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                if (!shown.length) return
                const step = e.key === 'ArrowDown' ? 1 : -1
                // From the field into the list and round, back to the field.
                const next = current + step
                setLit(next < -1 ? shown.length - 1 : next >= shown.length ? -1 : next)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                const url = current < 0 ? typed : shown[current]
                if (url) onOpen(url)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                if (value) setValue('')
                else onClose()
              }
            }}
          />
        </label>
        {shown.length > 0 && (
          <div ref={list} id="yl-sim-urls" className="yl-sim__urls" role="listbox">
            <span ref={highlight} className="yl-dd__hl" aria-hidden />
            <div className="yl-dd__heading">Recent</div>
            {shown.map((url, i) => (
              <div
                key={url}
                id={`yl-sim-url-${i}`}
                role="option"
                aria-selected={i === current}
                className="yl-dd__item"
                data-row
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => i !== current && setLit(i)}
                onMouseLeave={() => setLit(-1)}
                onClick={() => onOpen(url)}
              >
                <span className="yl-dd__icon">
                  <GlobeIcon size={14} />
                </span>
                <span className="yl-sim__url">{shortly(url)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="yl-qo__keys">
        <span className="yl-qo__key">
          <kbd className="yl-dd__key">↵</kbd>
          Open
        </span>
        <span className="yl-qo__key">
          <kbd className="yl-dd__key">esc</kbd>
          Close
        </span>
      </div>
    </div>
  )
}

/** The screen while the device is off, on every device: a round power button that boots
    it, the device's name (which opens the device menu from here) and its iOS. The preview
    Duo has nothing to boot: it says which Xcode brings it. `still`: drawn only, for the
    fold's copies of the device. Sized by the screen (container units). */
function OffScreen({
  device,
  preview = false,
  waiting,
  chip,
  menuOpen = false,
  onDevice,
  onBoot,
  still = false,
}: {
  device: SimDevice
  preview?: boolean
  /** What it's doing meanwhile ("Booting…"): Boot says so, with a running mark. */
  waiting?: string | undefined
  chip?: RefObject<HTMLButtonElement | null>
  menuOpen?: boolean
  onDevice?: (fromKeys: boolean) => void
  onBoot?: () => void
  still?: boolean
}) {
  return (
    <div
      className="yl-off"
      data-busy={waiting ? '' : undefined}
      data-preview={preview || undefined}
      inert={still}
      aria-hidden={still || undefined}
    >
      <button
        ref={still ? undefined : chip}
        className="yl-off__device"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => onDevice?.(e.detail === 0)}
      >
        <span className="yl-off__name">{device.name}</span>
        <ChevronIcon size={11} className="yl-off__chevron" />
      </button>
      <span className="yl-off__meta">{preview ? `Comes with ${DUO_XCODE}` : device.runtime}</span>
      {!preview && (
        <button className="yl-off__boot" disabled={!!waiting} onClick={onBoot}>
          {waiting ? <RunningIcon kind="chase" /> : <PowerIcon size={14} />}
          <span className="yl-off__boot-text" key={waiting ?? 'boot'}>
            {waiting ?? 'Boot'}
          </span>
        </button>
      )}
    </div>
  )
}

type Box = { x: number; y: number; w: number; h: number }

/** A fold under way: which way, and the two shapes' ratios. */
type Morph = { to: 'fold' | 'unfold'; at: number; openRatio: number; closedRatio: number }

/** An element's box within another's. */
function boxIn(outer: HTMLElement, el: HTMLElement): Box {
  const o = outer.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height }
}

/** The device, drawn in CSS: its buttons, the glass and the screen, and the island, camera
    or the Duo's crease and hole. Its size comes from the stage (or `ratio`). */
function Device({
  ref,
  kind,
  open,
  land,
  camera,
  screen,
  name,
  frame,
  morphing = false,
  dropping = false,
  ratio,
  children,
  extra,
}: {
  ref?: Ref<HTMLDivElement>
  kind: Kind
  open: boolean
  land: boolean
  camera?: 'short' | 'long' | undefined
  screen: 'off' | 'starting' | 'live'
  name: string
  frame?: string | undefined
  /** Folding or unfolding: the fold draws it meanwhile. */
  morphing?: boolean
  /** Files dragged over it. */
  dropping?: boolean
  ratio?: number
  /** On the screen. */
  children?: ReactNode
  /** Over the device. */
  extra?: ReactNode
}) {
  return (
    <div
      ref={ref}
      className="yl-phone"
      data-kind={kind}
      data-open={open || undefined}
      data-land={land || undefined}
      data-camera={camera}
      data-screen={screen}
      data-morph={morphing || undefined}
      data-drop={dropping || undefined}
      style={ratio ? ({ '--ratio': ratio } as CSSProperties) : undefined}
    >
      {BUTTONS[kind].map((button) => (
        <span key={button} className="yl-phone__button" data-name={button} />
      ))}
      <div className="yl-phone__glass">
        <div className="yl-phone__screen">
          {frame && (
            <img
              className="yl-phone__frame"
              src={frame}
              alt={`${name}'s screen`}
              draggable={false}
            />
          )}
          {children}
          {screen === 'off' && !children && <span className="yl-phone__name">{name}</span>}
        </div>
        {open && <span className="yl-phone__crease" aria-hidden />}
      </div>
      {kind === 'phone' && <span className="yl-phone__island" aria-hidden />}
      {kind === 'pad' && <span className="yl-phone__cam" aria-hidden />}
      {/* The Duo's cover camera, in a hole at the top (Touch ID, no island); open, the
          inner one is under the display, all but invisible. */}
      {kind === 'fold' && <span className="yl-phone__hole" aria-hidden />}
      {extra}
    </div>
  )
}

/**
 * The Duo folding or unfolding, drawn over the device (hidden meanwhile). Open, it's two
 * leaves: the left half stays, the right half swings over on the hinge, its inside going
 * dark as it turns away and its back, the cover display, lightening as it comes round, so
 * the stack ends up where the left half was. Meanwhile the device grows (or shrinks) from
 * one shape's size and place to the other's: the cover is drawn at its own size squeezed
 * to the half it backs, and the growth undoes the squeeze, so the last frame is the closed
 * device exactly and nothing jumps when it takes over. Unfolding plays it the other way:
 * the cover shrinks to the half, then opens out. The foot below glides along.
 */
function Fold({
  morph,
  name,
  frame,
  off,
  stage,
  phone,
  foot,
  from,
}: {
  morph: Morph
  name: string
  /** The live screen: the display that's coming on shows it. */
  frame: string | undefined
  /** What an off screen shows (drawn only). */
  off: ReactNode
  stage: RefObject<HTMLDivElement | null>
  phone: RefObject<HTMLDivElement | null>
  foot: RefObject<HTMLDivElement | null>
  /** Where the device and the foot were drawn before. */
  from: RefObject<{ phone: Box; foot: Box } | null>
}) {
  const root = useRef<HTMLDivElement>(null)
  // Where it starts, as it was when the fold began (kept if the effect runs again).
  const start = useRef<{ phone: Box; foot: Box } | null>(null)
  const folding = morph.to === 'fold'

  useLayoutEffect(() => {
    const el = root.current
    const area = stage.current
    const real = phone.current
    const last = (start.current ??= from.current)
    if (!el || !area || !real || !last) return
    const now = boxIn(area, real)
    const opened = folding ? last.phone : now
    const closed = folding ? now : last.phone
    const half = opened.w / 2
    Object.assign(el.style, {
      left: `${opened.x}px`,
      top: `${opened.y}px`,
      width: `${opened.w}px`,
      height: `${opened.h}px`,
    })
    const cover = el.querySelector<HTMLElement>('.yl-fold__back > .yl-phone')
    if (cover) cover.style.transform = `scale(${half / closed.w}, ${opened.h / closed.h})`
    // Folded, the left half's box is the closed device's.
    const small = `translate(${closed.x - opened.x}px, ${closed.y - opened.y}px) scale(${closed.w / half}, ${closed.h / opened.h})`
    const depth = opened.w * 2.4
    const flat = `perspective(${depth}px) rotateY(0deg)`
    const over = `perspective(${depth}px) rotateY(-180deg)`
    const swing: KeyframeAnimationOptions = {
      duration: SWING_MS,
      delay: folding ? 0 : UNFOLD_SWING_AT,
      easing: SWING_EASE,
      fill: 'both',
    }
    const size: KeyframeAnimationOptions = {
      duration: SIZE_MS,
      delay: folding ? FOLD_MS - SIZE_MS : 0,
      easing: SIZE_EASE,
      fill: 'both',
    }
    // Unfolding runs each one backwards.
    const played: Animation[] = []
    const play = (
      target: Element | null | undefined,
      frames: Keyframe[],
      options: KeyframeAnimationOptions,
    ) => {
      if (target) played.push(target.animate(folding ? frames : [...frames].reverse(), options))
    }
    const shade = (of: string, frames: Keyframe[]) =>
      play(el.querySelector(`.yl-fold__shade[data-of='${of}']`), frames, swing)
    play(el.querySelector('.yl-fold__turn'), [{ transform: flat }, { transform: over }], swing)
    shade('front', [{ opacity: 0 }, { opacity: 0.5, offset: 0.5 }, { opacity: 0.5 }])
    shade('back', [{ opacity: 0.45 }, { opacity: 0.45, offset: 0.5 }, { opacity: 0 }])
    shade('left', [{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 0.32 }])
    // The half that stays rounds its corners at the hinge as the cover comes over, to the
    // cover's own (squeezed as it is), so its square ones never show past them.
    const round = cover ? parseFloat(getComputedStyle(cover).borderTopRightRadius) || 0 : 0
    play(
      el.querySelector('.yl-fold__left'),
      [
        { '--yl-fold-rx': '0px', '--yl-fold-ry': '0px' },
        { '--yl-fold-rx': '0px', '--yl-fold-ry': '0px', offset: 0.45 },
        {
          '--yl-fold-rx': `${(round * half) / closed.w}px`,
          '--yl-fold-ry': `${(round * opened.h) / closed.h}px`,
        },
      ],
      swing,
    )
    // Its shadow goes too, under the cover's own.
    play(
      el.querySelector('.yl-fold__left > .yl-phone'),
      [{ '--yl-shadow': 1 }, { '--yl-shadow': 1, offset: 0.45 }, { '--yl-shadow': 0 }],
      swing,
    )
    play(el, [{ transform: 'none' }, { transform: small }], size)
    // The foot below glides from where it was.
    const under = foot.current
    const dy = under ? last.foot.y - boxIn(area, under).y : 0
    if (under && Math.abs(dy) > 0.5)
      played.push(
        under.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], {
          ...size,
          fill: 'backwards',
        }),
      )
    return () => {
      for (const one of played) one.cancel()
    }
  }, [])

  const inner = (shade: string) => (
    <Device
      kind="fold"
      open
      land={morph.openRatio > 1}
      ratio={morph.openRatio}
      screen={!folding && frame ? 'live' : 'off'}
      name={name}
      frame={folding ? undefined : frame}
      extra={<span className="yl-fold__shade" data-of={shade} />}
    >
      {!(!folding && frame) && off}
    </Device>
  )
  return (
    <div ref={root} className="yl-fold" aria-hidden>
      <div className="yl-fold__left">{inner('left')}</div>
      <div className="yl-fold__turn">
        <div className="yl-fold__front">{inner('front')}</div>
        <div className="yl-fold__back">
          <Device
            kind="fold"
            open={false}
            land={false}
            ratio={morph.closedRatio}
            screen={folding && frame ? 'live' : 'off'}
            name={name}
            frame={folding ? frame : undefined}
            extra={<span className="yl-fold__shade" data-of="back" />}
          >
            {!(folding && frame) && off}
          </Device>
        </div>
      </div>
    </div>
  )
}
