import type { AppUpdateController } from './app-updater.js'

/**
 * The last step of a quit, once the server and the host have ended.
 *
 * On Windows this is where Update installs: the installer waits only about two seconds for the
 * app before it ends every process of it by force, so started at the click it could cut off a
 * server that is still saving. It opens the app again itself.
 *
 * Someone who started the app again while it was still quitting gets it back: this process held
 * the single-instance lock, so that launch did nothing. When the quit is about to install an
 * update, the installer brings the app back instead of a relaunch that it would run into. On
 * macOS that is so for every update the system already has, also when agents were running.
 */
export function endApp(options: {
  updater: Pick<AppUpdateController, 'install' | 'installsOnQuit'> | undefined
  /** Update was pressed, and nothing has started the installer yet. */
  installRequested: boolean
  /** The app was started again while it was quitting. */
  startAgain: boolean
  onInstall: () => void
  relaunch: () => void
  quit: () => void
}): void {
  const { updater } = options
  const install =
    options.installRequested || (options.startAgain && updater?.installsOnQuit() !== undefined)
  if (install) {
    options.onInstall()
    // Starts the installer and quits by itself.
    if (updater?.install()) return
    // Nothing was installed: the app comes back and says why.
    options.relaunch()
  } else if (options.startAgain) options.relaunch()
  options.quit()
}
