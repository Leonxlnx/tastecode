/**
 * Settings › About: which TasteCode this is, its updates, and where its source lives, as the
 * classic client's About had them (apps/web/src/ui/Settings.tsx, AboutSettings).
 *
 * - The version: the desktop app's, or "Browser" in a plain browser.
 * - Updates: what the app updater is doing, and the one thing to do now: check, or restart
 *   into a downloaded version. While chats run, restarting asks first, here in the row:
 *   not now, when they finish, or stop them and update. Waiting for them, it can install
 *   now (asked once more, since that stops them) or later. A build without the app updater
 *   (one run from source) compares its checkout with GitHub through TasteCode's server.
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
import { UpdateIcon } from '../features/shell/icons'
import { ExternalIcon, FileIcon, GitHubIcon, InfoIcon, RunningIcon } from '../icons'
import { Heading, Toggle } from '../Settings'
import { inDesktop, shellBridge } from '../shell'
import { updates, useInstall, useUpdate } from '../signals'
import { PRODUCT_NAME } from '../product'
import {
  chatCount,
  INSTALL_FAILED,
  notInstalled,
  plainUpdateError,
  runningLabel,
  waitingLabel,
} from '../updates'

/** TasteCode's repository (the profile menu's Help rows open its pages too). */
const REPOSITORY = 'https://github.com/Leonxlnx/tastecode'

const short = (sha: string) => sha.slice(0, 7)

/** What the checkout's comparison with GitHub says, on the row's one line. */
function sourceVerdict(check: SourceCheck | undefined): string | undefined {
  if (!check || check.error) return undefined
  if (check.upToDate) return check.remote ? `Up to date · ${short(check.remote.sha)}` : 'Up to date'
  if (check.upToDate === false && check.remote)
    return `Newer: ${short(check.remote.sha)} · pull and restart`
  // Without the local commit, a newer one on GitHub is only a guess.
  return check.remote ? `This commit unknown · latest ${short(check.remote.sha)}` : 'No answer'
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
    <>
      <Heading title="Diagnostics" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Keep a diagnostics log on this computer"
            detail="Writes crashes, hangs and errors of the app’s window to a file that stays on this computer"
            on={on}
            onChange={change}
          />
        </div>
        <button
          className="yl-set__add"
          onClick={() => void shell.openDiagnostics?.().catch(() => {})}
        >
          <span className="yl-set__icon">
            <ExternalIcon />
          </span>
          Open diagnostics folder
        </button>
      </div>
    </>
  )
}

export function About() {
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
  const restarting = ready && (install.phase === 'checking' || install.phase === 'installing')
  const running = 'running' in install ? install.running : 0
  const one = running === 1
  const lookingNow = checking || nativeChecking

  const check = async () => {
    setChecking(true)
    try {
      if (native) await updates.check()
      else setSource(await updates.source())
    } finally {
      setChecking(false)
    }
  }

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
      ? `Desktop · ${update.currentVersion || 'pre-release'}`
      : 'Browser'
  const commit = source?.localCommit ? ` · ${short(source.localCommit)}` : ''

  // The row's own button: the one thing to do now (the question has its own, below).
  const verb = stopping
    ? one
      ? 'Stopping the chat…'
      : 'Stopping chats…'
    : restarting
      ? 'Restarting…'
      : ready
        ? 'Update'
        : downloading
          ? 'Downloading…'
          : preparing
            ? 'Getting it ready…'
            : lookingNow
              ? 'Checking…'
              : update?.status === 'error'
                ? 'Retry'
                : 'Check for updates'
  const busy = lookingNow || downloading || preparing || stopping || restarting
  const unfolded = asking || waiting

  return (
    <>
      <Heading title="About" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="yl-set__agent">
            <span className="yl-set__icon">
              <InfoIcon />
            </span>
            <span className="yl-set__agent-name">{PRODUCT_NAME}</span>
            <span className="yl-set__version">
              {update === undefined ? 'Looking for it' : `${version}${commit}`}
            </span>
          </div>
          <div className="yl-set__account" data-open={unfolded ? '' : undefined}>
            <div className="yl-set__line">
              <div className="yl-set__row" data-still="">
                <span className="yl-set__icon">
                  <UpdateIcon />
                </span>
                <span className="yl-set__name">Updates</span>
                {state && (
                  <span className="yl-set__state">
                    {(lookingNow || downloading || preparing || stopping) && (
                      <RunningIcon kind="chase" />
                    )}
                    {state}
                  </span>
                )}
              </div>
              {!unfolded && (native || host.engine) && (
                <button
                  className="yl-set__btn"
                  data-ink={ready && !busy ? '' : undefined}
                  disabled={busy}
                  onClick={() => {
                    if (ready) void updates.requestInstall()
                    else void check()
                  }}
                >
                  {verb}
                </button>
              )}
            </div>
            <div className="yl-acc" data-open={unfolded ? '' : undefined} inert={!unfolded}>
              <div className="yl-acc__inner">
                <div className="yl-set__detail">
                  {asking ? (
                    <div className="yl-set__ask">
                      <span>{one ? 'Restarting stops it.' : 'Restarting stops them.'}</span>
                      <button className="yl-set__btn" onClick={() => updates.cancelInstall()}>
                        Not now
                      </button>
                      <button
                        className="yl-set__btn"
                        onClick={() => updates.installWhenChatsFinish()}
                      >
                        {one ? 'When it finishes' : 'When they finish'}
                      </button>
                      <button
                        className="yl-set__btn"
                        data-ink=""
                        onClick={() => void updates.stopChatsAndInstall()}
                      >
                        {`Stop ${chatCount(running)} and update`}
                      </button>
                    </div>
                  ) : confirmStop ? (
                    <div className="yl-set__ask">
                      <span>{`Stop ${chatCount(running)} now? Queued messages stay.`}</span>
                      <button className="yl-set__btn" onClick={() => setConfirmStop(false)}>
                        Keep waiting
                      </button>
                      <button
                        className="yl-set__btn"
                        data-ink=""
                        onClick={() => {
                          setConfirmStop(false)
                          void updates.stopChatsAndInstall()
                        }}
                      >
                        {`Stop ${chatCount(running)} and install`}
                      </button>
                    </div>
                  ) : (
                    <div className="yl-set__ask">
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
                        onClick={() => setConfirmStop(true)}
                      >
                        Install now
                      </button>
                    </div>
                  )}
                </div>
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
      </div>
      <Diagnostics />
      <Heading title="Source" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="yl-set__account">
            <div className="yl-set__line">
              <div className="yl-set__row" data-still="">
                <span className="yl-set__icon">
                  <GitHubIcon />
                </span>
                {/* The repository keeps its name (installed copies update from it). */}
                <span className="yl-set__name">{PRODUCT_NAME} on GitHub</span>
              </div>
              <button
                className="yl-set__btn"
                aria-label="Open the source on GitHub"
                onClick={() => openLink(REPOSITORY)}
              >
                Open
              </button>
            </div>
          </div>
          <Licences />
        </div>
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
    <div className="yl-set__account">
      <div className="yl-set__line">
        <div className="yl-set__row" data-still="">
          <span className="yl-set__icon">
            <FileIcon />
          </span>
          <span className="yl-set__name">Open-source licences</span>
        </div>
        <button
          className="yl-set__btn"
          aria-label="Open the folder of the open-source licences"
          onClick={() => void shell.openLicences?.().catch(() => {})}
        >
          Open folder
        </button>
      </div>
    </div>
  )
}
