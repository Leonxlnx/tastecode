/**
 * Settings › About: which TasteCode this is, its updates, and where its source lives, as the
 * classic client's About had them (apps/web/src/ui/Settings.tsx, AboutSettings).
 *
 * - The app itself: its icon, its name and version, and what the updater is doing.
 * - The version: the desktop app's, or "Browser" in a plain browser.
 * - Updates: what the app updater is doing, and the one thing to do now: check, or restart
 *   into a downloaded version. While chats run, restarting asks first, here in the row:
 *   not now, when they finish, or now, after which they go on; where chats don't do that,
 *   stop them and update. Waiting for them, it can install now (asked once more when that
 *   stops them) or later. A source checkout compares itself
 *   with GitHub through the server. A packaged test build shows only its version.
 * - Diagnostics, in the desktop app only: whether the shell keeps its local log of the window's
 *   crashes, hangs and errors (off until turned on), and its folder, to find the log and send it
 *   along when something broke. The window has no menu bar on Windows, so this is the way in.
 * - Source: the repository on GitHub, opened in your browser; in the desktop app also the
 *   folder of the open-source licences that ship with it.
 *
 * The sidebar's update row offers the same (features/sidebar/UpdateRow.tsx); both follow signals.ts.
 */
import { useEffect, useState } from 'react'
import { Fold } from '../Fold'
import type { SourceCheck } from '@yolren/contracts'
import { openLink } from '../chat/store'
import { host } from '../host'
import { helpRows } from '../help'
import { openFeedback, useCanSendFeedback } from '../features/feedback/feedback'
import logo from '../assets/logo.png'
import { NewsIcon } from './RowIcons'
import { Acts } from './Acts'
import { useEscapeCloses } from './escape'
import { GoRow, PageTop, SettingRow } from './parts'
import { ChatIcon, CheckDiscIcon, FileIcon, GitHubIcon, WarningIcon } from '../icons'
import { SwapText } from '../pages/SwapText'
import { inDesktop, shellBridge } from '../shell'
import { updates, useInstall, useUpdate } from '../signals'
import { PRODUCT_NAME } from '../product'
import {
  chatCount,
  goOnLabel,
  INSTALL_FAILED,
  notInstalled,
  plainUpdateError,
  runningLabel,
  waitingLabel,
} from '../updates'

/** TasteCode's repository (the profile menu's Help rows open its pages too). */
const REPOSITORY = 'https://github.com/Leonxlnx/tastecode'

const HELP = {
  Documentation: { icon: <FileIcon />, about: 'How everything works' },
  'Send feedback': { icon: <ChatIcon />, about: 'What is broken, or missing' },
  'What’s new': { icon: <NewsIcon />, about: 'What each version brought' },
}

const short = (sha: string) => sha.slice(0, 7)

/** What the checkout's comparison with GitHub says, on the row's one line. */
function sourceVerdict(check: SourceCheck | undefined): string | undefined {
  if (!check || check.error) return undefined
  if (check.upToDate) return check.remote ? `Up to date · ${short(check.remote.sha)}` : 'Up to date'
  if (check.upToDate === false && check.remote)
    return `${short(check.remote.sha)} is out · pull and restart`
  // Without the local commit, a newer one on GitHub is only a guess.
  return check.remote ? `Latest is ${short(check.remote.sha)}` : 'No answer'
}

/**
 * The shell's local diagnostics log: a switch, and a button that opens its folder. Nothing
 * outside the desktop app, or while the shell has not said yet whether the log is on.
 */
function Diagnostics() {
  const [on, setOn] = useState<boolean>()
  useEffect(() => {
    const shell = shellBridge()
    if (!inDesktop() || !shell?.getDiagnosticsEnabled) return
    let live = true
    shell.getDiagnosticsEnabled().then(
      (enabled) => live && setOn(enabled),
      () => {},
    )
    return () => {
      live = false
    }
  }, [])
  const shell = shellBridge()
  if (on === undefined || !shell) return null

  const change = (next: boolean) => {
    const was = on
    setOn(next)
    shell.setDiagnosticsEnabled?.(next).then(setOn, () => setOn(was))
  }

  return (
    <SettingRow icon={<WarningIcon />} label="Keep an error log" info="Only on this computer">
      <button
        className="yl-set__btn"
        aria-label="Open the folder of the error log"
        onClick={() => void shell.openDiagnostics?.().catch(() => {})}
      >
        Open folder
      </button>
      <button
        type="button"
        className="f-about__switch"
        role="switch"
        aria-label="Keep an error log"
        aria-checked={on}
        onClick={() => change(!on)}
      >
        <span className="yl-switch" data-on={on ? '' : undefined} aria-hidden />
      </button>
    </SettingRow>
  )
}

/** How long the button says that there is nothing newer. */
const SAID_MS = 2600

export function About() {
  const feedback = useCanSendFeedback()
  const update = useUpdate()
  const install = useInstall()
  const [checking, setChecking] = useState(false)
  const [source, setSource] = useState<SourceCheck>()
  // Waiting for chats, Install now stops them: it asks once more, here.
  const [confirmStop, setConfirmStop] = useState(false)
  useEffect(() => {
    if (install.phase !== 'waiting') setConfirmStop(false)
  }, [install.phase])

  const native = update !== undefined && update.status !== 'unsupported'
  const ready = update?.status === 'ready'
  const nativeChecking = update?.status === 'checking'
  const downloading = update?.status === 'downloading'
  const preparing = update?.status === 'preparing'
  const asking = ready && install.phase === 'confirming'
  const waiting = ready && install.phase === 'waiting'
  const stopping = ready && install.phase === 'stopping'
  // As every question in Settings: Escape is its Not now, and its Keep waiting.
  useEscapeCloses(asking, () => updates.cancelInstall())
  useEscapeCloses(waiting && confirmStop, () => setConfirmStop(false))
  const restarting = ready && (install.phase === 'checking' || install.phase === 'installing')
  const running = 'running' in install ? install.running : 0
  const one = running === 1
  /** How many of them go on after the update; undefined where chats are stopped for it. */
  const goOn = 'goOn' in install ? install.goOn : undefined
  const lookingNow = checking || nativeChecking

  /** Asked for here and answered "nothing newer": the button says so for a moment. */
  const [upToDate, setUpToDate] = useState(false)
  useEffect(() => {
    if (!upToDate) return
    const timer = setTimeout(() => setUpToDate(false), SAID_MS)
    return () => clearTimeout(timer)
  }, [upToDate])
  const check = async () => {
    setChecking(true)
    setUpToDate(false)
    try {
      if (native) setUpToDate((await updates.check())?.status === 'current')
      else {
        const found = await updates.source()
        setSource(found)
        setUpToDate(found.upToDate === true)
      }
    } finally {
      setChecking(false)
    }
  }
  /** Install now where the chats go on after it. When they no longer do, it goes on waiting. */
  const installNow = async () => {
    await updates.updateNow()
    if (updates.install().phase === 'waiting') setConfirmStop(true)
  }
  /** What a build from the source is behind by: it is pulled, not installed from here. */
  const behind =
    !native && source?.upToDate === false && source.remote && source.localCommit
      ? `${REPOSITORY}/compare/${source.localCommit}...${source.remote.sha}`
      : undefined

  const state = lookingNow
    ? 'Checking'
    : update?.status === 'current'
      ? 'Up to date'
      : downloading
        ? `Downloading${update.version ? ` ${update.version}` : ''}${update.progress === undefined ? '' : ` · ${update.progress}%`}`
        : preparing
          ? `Getting ${update.version ?? 'it'} ready`
          : ready
            ? waiting
              ? waitingLabel(running)
              : asking
                ? runningLabel(running)
                : stopping
                  ? `Stopping ${chatCount(running)}`
                  : `${update.version ?? 'Update'} ready`
            : sourceVerdict(source)
  const error =
    update?.status === 'error'
      ? `The update didn’t work. ${plainUpdateError(update.error)}`
      : source?.error
        ? `GitHub couldn’t be asked. ${source.error}`
        : ready && install.phase === 'idle' && install.failed
          ? INSTALL_FAILED
          : ready && update.installFailed && install.phase === 'idle'
            ? notInstalled(update)
            : null

  const version = !update
    ? ''
    : inDesktop()
      ? update.currentVersion
        ? `Version ${update.currentVersion}`
        : 'Pre-release'
      : 'In the browser'
  const commit = source?.localCommit ? ` · ${short(source.localCommit)}` : ''

  const to = update?.version ? ` to version ${update.version}` : ''
  // The one button, and the one thing to do now (the question has its own, below). It stays the same
  // button from the check to the restart: its words change letter by letter, it grows with them, fills
  // while the update comes and turns to the app's colour once it can be pressed.
  const verb = stopping
    ? one
      ? 'Stopping the chat…'
      : 'Stopping chats…'
    : restarting
      ? 'Restarting…'
      : ready
        ? `Update now${to}`
        : downloading
          ? `Downloading${update.version ? ` ${update.version}` : ''}`
          : preparing
            ? 'Getting it ready…'
            : lookingNow
              ? 'Checking…'
              : upToDate
                ? 'Up to date'
                : behind
                  ? 'See what’s new'
                  : update?.status === 'error'
                    ? 'Try again'
                    : 'Check for updates'
  const busy = lookingNow || downloading || preparing || stopping || restarting
  const unfolded = asking || waiting

  return (
    <>
      <PageTop title="About" />
      <header className="f-about__app">
        <img src={logo} alt="" width={76} height={76} draggable={false} />
        <h3>{PRODUCT_NAME}</h3>
        <p>
          {update === undefined ? 'Version' : `${version}${commit}`}
          <span className="f-about__state" role="status">
            {state && ` · ${state}`}
          </span>
        </p>
        {!unfolded && !shellBridge()?.testBuild && (native || host.engine) && (
          <button
            className="yl-set__btn f-about__do"
            data-ink={ready && !busy ? '' : undefined}
            aria-label={verb}
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return
              if (ready) void updates.requestInstall()
              else if (behind && !upToDate) openLink(behind)
              else void check()
            }}
          >
            <i
              className="f-about__fill"
              style={{ width: `${downloading ? (update.progress ?? 0) : preparing ? 100 : 0}%` }}
              aria-hidden
            />
            <SwapText text={verb} />
          </button>
        )}
      </header>
      <div className="yl-set__sheet f-about" data-empty={(!unfolded && !error) || undefined}>
        <div className="yl-acc" data-open={unfolded ? '' : undefined} inert={!unfolded}>
          <div className="yl-acc__inner">
            <div className="yl-set__detail">
              {asking ? (
                <Acts at="asks">
                  <span>
                    {goOn !== undefined
                      ? `${goOnLabel(running, goOn)}.`
                      : one
                        ? 'Restarting stops it.'
                        : 'Restarting stops them.'}
                  </span>
                  <button className="yl-set__btn" onClick={() => updates.cancelInstall()}>
                    Not now
                  </button>
                  <button className="yl-set__btn" onClick={() => updates.installWhenChatsFinish()}>
                    {one ? 'When it finishes' : 'When they finish'}
                  </button>
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    onClick={() => void updates.updateNow()}
                  >
                    {goOn === undefined ? `Stop ${chatCount(running)} and update` : 'Update now'}
                  </button>
                </Acts>
              ) : confirmStop ? (
                <Acts at="again">
                  <span>{`Stop ${chatCount(running)} now? Queued messages stay.`}</span>
                  <button className="yl-set__btn" onClick={() => setConfirmStop(false)}>
                    Keep waiting
                  </button>
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    onClick={() => {
                      setConfirmStop(false)
                      void updates.updateNow()
                    }}
                  >
                    {`Stop ${chatCount(running)} and install`}
                  </button>
                </Acts>
              ) : (
                <Acts at="acts">
                  <span>
                    {one
                      ? 'It installs by itself once the chat ends.'
                      : 'It installs by itself once they end.'}
                  </span>
                  <button className="yl-set__btn" onClick={() => updates.cancelInstall()}>
                    Install later
                  </button>
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    onClick={() => {
                      if (goOn === undefined) setConfirmStop(true)
                      else void installNow()
                    }}
                  >
                    Install now
                  </button>
                </Acts>
              )}
            </div>
          </div>
        </div>
        <Fold>
          {error && (
            <div className="yl-set__detail">
              <p
                className="yl-set__note yl-set__note--error"
                title={
                  // The updater's own words, when the sentence leaves them out.
                  update?.status === 'error' && update.error && !error.includes(update.error)
                    ? update.error
                    : undefined
                }
              >
                {error}
              </p>
            </div>
          )}
        </Fold>
      </div>
      <div className="yl-set__sheet">
        {/* The repository keeps its name (installed copies update from it). */}
        {helpRows(feedback).map(({ label, url }) => (
          <GoRow
            key={label}
            icon={HELP[label].icon}
            label={label}
            about={HELP[label].about}
            out={!!url}
            onClick={() => (url ? openLink(url) : openFeedback('account_menu'))}
          />
        ))}
        <GoRow
          icon={<GitHubIcon />}
          label="Source on GitHub"
          about="The code, open to everyone"
          name="Open the source on GitHub"
          out
          onClick={() => openLink(REPOSITORY)}
        />
      </div>
      <div className="yl-set__sheet">
        <Licences />
        <Diagnostics />
      </div>
    </>
  )
}

/**
 * The open-source licences that ship with the desktop app: a row whose button opens their
 * folder (the shell's `openLicences`). Not in a plain browser, or a shell without it.
 */
function Licences() {
  const shell = shellBridge()
  if (!inDesktop() || !shell?.openLicences) return null
  return (
    <GoRow
      icon={<CheckDiscIcon />}
      label="Open-source licenses"
      about="What others made that ships with it"
      name="Open the folder of the open-source licenses"
      onClick={() => void shell.openLicences?.().catch(() => {})}
      out
    />
  )
}
