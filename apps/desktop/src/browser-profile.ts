import path from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  systemPreferences,
  webContents,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { clearBrowsingData } from './browser-clear.js'
import { restartBrowserPage } from './browser-page-state.js'
import { BrowserDownloads } from './browser-downloads.js'
import { BrowserExtensions, type BrowserExtensionInfo } from './browser-extensions.js'
import {
  createBrowserPermissions,
  permissionQuestion,
  SitePermissionStore,
  siteOf,
  type SiteAnswer,
  type SitePermission,
} from './browser-permissions.js'
import {
  AGENT_BROWSER_PARTITION,
  BROWSER_PARTITION,
  configureBrowserSession,
  configuredBrowserSession,
  leaveBrowserPage,
  type BrowserSessionServices,
} from './embedded-browser.js'

/**
 * The in-app Browser's profile: its session (sign-ins and site storage, kept on disk under the
 * app's data folder), the site permissions the user gave, its downloads and its extensions.
 * One per app data folder, so a separate data folder (HARNESS_DESKTOP_DATA_DIR) is a
 * separate profile. Main wires it in with `services` (for configureEmbeddedBrowser),
 * `start()` once the app is ready (it also writes cookies out on quit) and `handleIpc()` for the
 * window's calls.
 */
export type BrowserProfile = {
  services: BrowserSessionServices
  start(): void
  flush(): Promise<void>
  handleIpc(requireOwnRenderer: (contents: WebContents) => void): void
}

export type SitePermissionEntry = { site: string; permissions: Record<string, string> }
export type BrowserExtensionsAnswer = { extensions: BrowserExtensionInfo[]; error?: string }

export function createBrowserProfile(options: {
  dataDirectory: string
  downloadsDirectory: () => string
  appName: string
}): BrowserProfile {
  const store = new SitePermissionStore(
    path.join(options.dataDirectory, 'browser-permissions.json'),
  )
  const downloads = new BrowserDownloads({ directory: options.downloadsDirectory })

  const services: BrowserSessionServices = {
    permissions: createBrowserPermissions({
      store,
      ask: (site, kinds, from) => ask(site, kinds, options.appName, from),
      // macOS ends an app that opens the camera without a usage description in its
      // Info.plist, and the app has none yet (only the microphone's, for dictation).
      unavailable: process.platform === 'darwin' ? ['camera'] : [],
      usable: macMicrophone,
    }),
    download: (item, embedder) => downloads.start(item, embedder),
    agentSession: () => agentSession(),
    userSession: () => browserSession(),
  }

  const browserSession = () => {
    const made = session.fromPartition(BROWSER_PARTITION)
    configureBrowserSession(made, services)
    return made
  }
  // The agent's: in memory, so it starts empty at every launch; no extensions are loaded into it.
  const agentSession = () => {
    const made = session.fromPartition(AGENT_BROWSER_PARTITION)
    configureBrowserSession(made, services, 'agent')
    return made
  }
  const flush = async () => {
    await configuredBrowserSession()?.cookies.flushStore()
  }
  const extensions = new BrowserExtensions(
    path.join(options.dataDirectory, 'browser-extensions'),
    () => browserSession().extensions,
  )

  return {
    services,
    start() {
      // Cookies reach the disk every 30 s; the first quit request writes the last ones out
      // while the app still stops its server.
      app.once('before-quit', () => {
        // Before the windows close and the session goes with them: see unloadForQuit.
        extensions.unloadForQuit()
        void flush().catch(() => {})
      })
      // The session is only made at start when there are extensions to load into it; otherwise
      // the first Browser page makes it, as before.
      void extensions
        .any()
        .then((any) => (any ? extensions.loadAll() : undefined))
        .catch((error: unknown) => console.warn('[browser] could not load extensions', error))
    },
    flush,
    handleIpc(requireOwnRenderer) {
      const own = (event: IpcMainInvokeEvent) => requireOwnRenderer(event.sender)

      ipcMain.handle('harness:restartBrowserPage', (event, guestId: unknown) => {
        own(event)
        if (!Number.isSafeInteger(guestId)) return false
        return restartBrowserPage(webContents.fromId(guestId as number), event.sender)
      })

      ipcMain.handle('harness:leaveBrowserPage', (event, guestId: unknown) => {
        own(event)
        if (!Number.isSafeInteger(guestId)) return false
        return leaveBrowserPage(webContents.fromId(guestId as number), event.sender)
      })

      ipcMain.handle('harness:browserDownloadAction', (event, id: unknown, action: unknown) => {
        own(event)
        downloads.act(id, action, event.sender, (file) => shell.showItemInFolder(file))
      })

      ipcMain.handle('harness:browserExtensions', async (event) => {
        own(event)
        return { extensions: await extensions.list() } satisfies BrowserExtensionsAnswer
      })
      ipcMain.handle('harness:addBrowserExtension', async (event) => {
        own(event)
        const parent = BrowserWindow.fromWebContents(event.sender)
        const dialogOptions = {
          properties: ['openDirectory' as const],
          title: 'Choose an unpacked extension folder',
        }
        const picked = parent
          ? await dialog.showOpenDialog(parent, dialogOptions)
          : await dialog.showOpenDialog(dialogOptions)
        const folder = picked.canceled ? undefined : picked.filePaths[0]
        if (!folder)
          return { extensions: await extensions.list() } satisfies BrowserExtensionsAnswer
        try {
          return { extensions: await extensions.add(folder) } satisfies BrowserExtensionsAnswer
        } catch (cause) {
          return {
            extensions: await extensions.list(),
            error:
              cause instanceof Error ? cause.message.slice(0, 300) : 'The extension was not added.',
          } satisfies BrowserExtensionsAnswer
        }
      })
      ipcMain.handle(
        'harness:setBrowserExtensionEnabled',
        async (event, folder: unknown, enabled: unknown) => {
          own(event)
          return { extensions: await extensions.setEnabled(folder, enabled) }
        },
      )
      ipcMain.handle('harness:removeBrowserExtension', async (event, folder: unknown) => {
        own(event)
        return { extensions: await extensions.remove(folder) }
      })

      ipcMain.handle('harness:clearBrowserData', async (event) => {
        own(event)
        await clearBrowsingData({
          user: browserSession(),
          agent: agentSession(),
          permissions: store,
        })
      })

      ipcMain.handle('harness:browserSitePermissions', (event) => {
        own(event)
        return store.list() satisfies SitePermissionEntry[]
      })
      ipcMain.handle('harness:forgetBrowserSite', (event, site: unknown) => {
        own(event)
        if (site !== null && (typeof site !== 'string' || siteOf(site) !== site)) {
          throw new Error('Invalid site')
        }
        store.forget(site ?? undefined)
        return store.list() satisfies SitePermissionEntry[]
      })
    },
  }
}

/** Asks in a native dialog over the window in front: a page can't draw over or fake it. */
async function ask(
  site: string,
  kinds: readonly SitePermission[],
  appName: string,
  from: unknown,
): Promise<SiteAnswer> {
  // Over the window that shows the asking tab; with none known, a dialog of its own (never an
  // arbitrary window, which could be a hidden page-capture window nobody sees).
  const tab = from as Partial<WebContents> | undefined
  const embedder = tab?.hostWebContents ?? undefined
  const shown = embedder ? BrowserWindow.fromWebContents(embedder) : null
  const parent = shown && !shown.isDestroyed() && shown.isVisible() ? shown : undefined
  const box = {
    type: 'question' as const,
    buttons: ['Allow', 'Block'],
    defaultId: 1,
    // Esc blocks: without cancelId Electron answers Esc with the first button, Allow.
    cancelId: 1,
    noLink: true,
    message: permissionQuestion(site, kinds),
    detail: `A page in ${appName}'s browser is asking.`,
    checkboxLabel: 'Remember for this site',
    checkboxChecked: true,
  }
  const result = parent
    ? await dialog.showMessageBox(parent, box)
    : await dialog.showMessageBox(box)
  return { allow: result.response === 0, remember: result.checkboxChecked }
}

/** On macOS the system asks for the microphone once too; elsewhere nothing more is asked. */
async function macMicrophone(kinds: readonly SitePermission[]): Promise<boolean> {
  if (process.platform !== 'darwin' || !kinds.includes('microphone')) return true
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'granted') return true
  if (status !== 'not-determined') return false
  return systemPreferences.askForMediaAccess('microphone')
}
