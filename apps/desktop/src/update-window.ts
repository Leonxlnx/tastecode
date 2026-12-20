import { readFileSync } from 'node:fs'
import { BrowserWindow, nativeTheme, screen, type Rectangle } from 'electron'
import { PRODUCT_NAME } from '@harness/contracts/product'
import type { AppUpdateState } from './app-updater.js'

export const UPDATE_WINDOW_APP_NAME = PRODUCT_NAME
export const UPDATE_WINDOW_WIDTH = 400
export const UPDATE_WINDOW_BODY_HEIGHT = 88
export const UPDATE_WINDOW_MAC_TITLEBAR_HEIGHT = 36
export const UPDATE_WINDOW_MAC_HEIGHT =
  UPDATE_WINDOW_BODY_HEIGHT + UPDATE_WINDOW_MAC_TITLEBAR_HEIGHT

const MAX_STATUS_LENGTH = 160
const MAX_VERSION_LENGTH = 64

export type UpdateWindowState = {
  version?: string
  status: string
  /** 0–100 for determinate progress; omit for an indeterminate bar. */
  progress?: number
}

export type UpdateWindowTheme = 'dark' | 'light'

export function parseUpdateWindowState(value: unknown): UpdateWindowState | null | undefined {
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  const candidate = value as Record<string, unknown>
  const status = typeof candidate['status'] === 'string' ? candidate['status'].trim() : ''
  if (!status || status.length > MAX_STATUS_LENGTH) return undefined

  let version: string | undefined
  if (candidate['version'] !== undefined) {
    if (typeof candidate['version'] !== 'string') return undefined
    const trimmed = candidate['version'].trim()
    if (trimmed.length > MAX_VERSION_LENGTH) return undefined
    if (trimmed.length > 0) version = trimmed
  }

  let progress: number | undefined
  if (candidate['progress'] !== undefined) {
    if (typeof candidate['progress'] !== 'number' || !Number.isFinite(candidate['progress'])) {
      return undefined
    }
    progress = Math.max(0, Math.min(100, Math.round(candidate['progress'])))
  }

  return {
    ...(version ? { version } : {}),
    status,
    ...(progress !== undefined ? { progress } : {}),
  }
}

export function updateWindowTitle(
  version?: string,
  appName: string = UPDATE_WINDOW_APP_NAME,
): string {
  const trimmed = version?.trim()
  return trimmed ? `Updating ${appName} (${trimmed})` : `Updating ${appName}`
}

/**
 * Maps an updater lifecycle state to the compact window's unified progress bar.
 * Download takes 0–70%, local verification/preparation sits at 76%, and the
 * restart handoff finishes around 82%.
 */
export function updateWindowStateFromAppUpdate(state: AppUpdateState): UpdateWindowState | null {
  switch (state.status) {
    case 'checking':
      return { status: 'Checking for updates…' }
    case 'downloading':
      return {
        ...(state.version ? { version: state.version } : {}),
        status: 'Downloading update…',
        ...(state.progress !== undefined
          ? { progress: Math.max(4, Math.min(70, Math.round(state.progress * 0.7))) }
          : {}),
      }
    case 'preparing':
      return {
        ...(state.version ? { version: state.version } : {}),
        status: 'Preparing update…',
        progress: 76,
      }
    case 'idle':
    case 'current':
    case 'ready':
    case 'error':
    case 'unsupported':
      return null
  }
}

export function centerUpdateWindowBounds(
  windowSize: { width: number; height: number },
  anchorBounds: Rectangle | undefined,
  workArea: Rectangle,
) {
  const target = anchorBounds ?? workArea
  const centeredX = Math.round(target.x + (target.width - windowSize.width) / 2)
  const centeredY = Math.round(target.y + (target.height - windowSize.height) / 2)
  const maxX = workArea.x + Math.max(0, workArea.width - windowSize.width)
  const maxY = workArea.y + Math.max(0, workArea.height - windowSize.height)
  return {
    x: Math.max(workArea.x, Math.min(centeredX, maxX)),
    y: Math.max(workArea.y, Math.min(centeredY, maxY)),
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const FALLBACK_ICON_DATA_URL =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#101010"/><path d="M16 26L32 14L48 26" stroke="#ededed" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="32" cy="44" r="7" fill="#ededed"/></svg>',
  ).toString('base64')

export function loadAppIconDataUrl(iconPath: string): string {
  try {
    const bytes = readFileSync(iconPath)
    return `data:image/png;base64,${bytes.toString('base64')}`
  } catch {
    return FALLBACK_ICON_DATA_URL
  }
}

export function buildUpdateWindowHtml(options: {
  platform: NodeJS.Platform
  theme: UpdateWindowTheme
  iconDataUrl: string
  initial: UpdateWindowState
}): string {
  const title = updateWindowTitle(options.initial.version)
  const indeterminate = options.initial.progress === undefined
  const width = indeterminate
    ? '38%'
    : `${Math.max(0, Math.min(100, options.initial.progress ?? 0))}%`
  const isMac = options.platform === 'darwin'

  return `<!doctype html>
<html lang="en" data-theme="${options.theme}" data-platform="${isMac ? 'darwin' : 'other'}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg: #1d1f21;
    --titlebar-bg: #26282b;
    --titlebar-line: rgba(255, 255, 255, 0.06);
    --titlebar-text: #b9bdc3;
    --text: #f2f3f5;
    --track: rgba(255, 255, 255, 0.14);
    --fill: #0a84ff;
    --icon-shadow: 0 2px 6px rgba(0, 0, 0, 0.36);
  }
  :root[data-theme='light'] {
    --bg: #f5f5f7;
    --titlebar-bg: #ebebee;
    --titlebar-line: rgba(0, 0, 0, 0.08);
    --titlebar-text: #48484c;
    --text: #1d1d1f;
    --track: rgba(0, 0, 0, 0.11);
    --fill: #007aff;
    --icon-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
  }
  * {
    box-sizing: border-box;
  }
  html,
  body {
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    overflow: hidden;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
    -webkit-app-region: drag;
  }
  .shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
  }
  .titlebar {
    display: flex;
    align-items: center;
    height: ${UPDATE_WINDOW_MAC_TITLEBAR_HEIGHT}px;
    padding: 0 16px 0 74px;
    background: var(--titlebar-bg);
    border-bottom: 1px solid var(--titlebar-line);
    color: var(--titlebar-text);
    font-size: 13px;
    font-weight: 600;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  :root[data-platform='other'] .titlebar {
    display: none;
  }
  .body {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 0 24px 2px;
    min-width: 0;
  }
  .icon {
    width: 48px;
    height: 48px;
    flex: none;
    border-radius: 11px;
    display: block;
    filter: drop-shadow(var(--icon-shadow));
  }
  .info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 11px;
  }
  .status {
    margin: 0;
    font-size: 14.5px;
    font-weight: 600;
    line-height: 1.25;
    letter-spacing: -0.012em;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .track {
    position: relative;
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background: var(--track);
    overflow: hidden;
  }
  .fill {
    position: absolute;
    inset: 0 auto 0 0;
    height: 100%;
    border-radius: 999px;
    background: var(--fill);
    transition: width 260ms cubic-bezier(0.23, 1, 0.32, 1);
  }
  .track[data-indeterminate='true'] .fill {
    width: 38% !important;
    transition: none;
    animation: update-indeterminate 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  }
  @keyframes update-indeterminate {
    0% {
      transform: translateX(-110%);
    }
    100% {
      transform: translateX(370%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .fill {
      transition: none;
    }
    .track[data-indeterminate='true'] .fill {
      animation: none;
      width: 60% !important;
      transform: none;
    }
  }
</style>
</head>
<body>
  <div class="shell">
    <div class="titlebar" id="title">${escapeHtml(title)}</div>
    <div class="body">
      <img class="icon" src="${escapeHtml(options.iconDataUrl)}" width="48" height="48" alt="" />
      <div class="info">
        <div class="status" id="status" role="status" aria-live="polite">${escapeHtml(options.initial.status)}</div>
        <div class="track" id="track" data-indeterminate="${indeterminate ? 'true' : 'false'}">
          <div class="fill" id="fill" style="width:${width}"></div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`
}

export function applyUpdateWindowStateScript(
  state: UpdateWindowState,
  theme: UpdateWindowTheme,
): string {
  const title = updateWindowTitle(state.version)
  const indeterminate = state.progress === undefined
  const width = indeterminate ? '38%' : `${Math.max(0, Math.min(100, state.progress ?? 0))}%`
  return `(() => {
    document.documentElement.dataset.theme = ${JSON.stringify(theme)};
    document.title = ${JSON.stringify(title)};
    const titleEl = document.getElementById('title');
    if (titleEl) titleEl.textContent = ${JSON.stringify(title)};
    const statusEl = document.getElementById('status');
    if (statusEl) statusEl.textContent = ${JSON.stringify(state.status)};
    const trackEl = document.getElementById('track');
    if (trackEl) trackEl.dataset.indeterminate = ${JSON.stringify(indeterminate ? 'true' : 'false')};
    const fillEl = document.getElementById('fill');
    if (fillEl) fillEl.style.width = ${JSON.stringify(width)};
  })()`
}

export type UpdateProgressWindowController = {
  show: (state: UpdateWindowState) => void
  hide: () => void
  isOpen: () => boolean
  window: () => BrowserWindow | undefined
  dispose: () => void
}

export function createUpdateProgressWindow(options: {
  iconPath: string
  platform?: NodeJS.Platform
  anchorWindow?: () => BrowserWindow | undefined
  onUserClose?: () => void
}): UpdateProgressWindowController {
  const platform = options.platform ?? process.platform
  const isMac = platform === 'darwin'
  let win: BrowserWindow | undefined
  let loaded = false
  let closingProgrammatically = false
  let latest: UpdateWindowState | undefined
  let iconDataUrl: string | undefined

  const currentTheme = (): UpdateWindowTheme => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')

  const windowBackground = (theme: UpdateWindowTheme): string =>
    theme === 'dark' ? '#1d1f21' : '#f5f5f7'

  const pushState = (target: BrowserWindow, state: UpdateWindowState) => {
    if (target.isDestroyed()) return
    const theme = currentTheme()
    target.setTitle(updateWindowTitle(state.version))
    target.setBackgroundColor(windowBackground(theme))
    if (state.progress === undefined) {
      target.setProgressBar(2, { mode: 'indeterminate' })
    } else {
      target.setProgressBar(Math.max(0, Math.min(1, state.progress / 100)))
    }
    if (!loaded) return
    void target.webContents
      .executeJavaScript(applyUpdateWindowStateScript(state, theme))
      .catch(() => {})
  }

  const handleThemeUpdated = () => {
    if (!win || win.isDestroyed() || !latest) return
    pushState(win, latest)
  }

  const destroyWindow = () => {
    nativeTheme.removeListener('updated', handleThemeUpdated)
    const target = win
    win = undefined
    loaded = false
    if (!target || target.isDestroyed()) return
    closingProgrammatically = true
    try {
      target.setProgressBar(-1)
      target.destroy()
    } finally {
      closingProgrammatically = false
    }
  }

  const show = (state: UpdateWindowState) => {
    latest = state
    if (win && !win.isDestroyed()) {
      pushState(win, state)
      if (!win.isVisible()) win.show()
      return
    }

    iconDataUrl ??= loadAppIconDataUrl(options.iconPath)
    const theme = currentTheme()
    const anchor = options.anchorWindow?.()
    const anchorBounds =
      anchor && !anchor.isDestroyed() && anchor.isVisible() ? anchor.getBounds() : undefined
    const display = anchorBounds
      ? screen.getDisplayMatching(anchorBounds)
      : screen.getPrimaryDisplay()
    const windowSize = {
      width: UPDATE_WINDOW_WIDTH,
      height: isMac ? UPDATE_WINDOW_MAC_HEIGHT : UPDATE_WINDOW_BODY_HEIGHT,
    }
    const position = centerUpdateWindowBounds(windowSize, anchorBounds, display.workArea)

    loaded = false
    const created = new BrowserWindow({
      width: windowSize.width,
      height: windowSize.height,
      useContentSize: !isMac,
      x: position.x,
      y: position.y,
      title: updateWindowTitle(state.version),
      backgroundColor: windowBackground(theme),
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      closable: true,
      show: false,
      autoHideMenuBar: true,
      ...(isMac
        ? {
            titleBarStyle: 'hidden' as const,
            trafficLightPosition: { x: 14, y: 12 },
          }
        : {
            frame: true,
            icon: options.iconPath,
          }),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    })
    win = created
    nativeTheme.on('updated', handleThemeUpdated)

    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', (event) => event.preventDefault())
    created.webContents.on('will-redirect', (event) => event.preventDefault())

    created.once('ready-to-show', () => {
      if (win !== created || created.isDestroyed()) return
      created.show()
    })
    created.webContents.once('did-finish-load', () => {
      if (win !== created || created.isDestroyed()) return
      loaded = true
      if (latest) pushState(created, latest)
    })
    created.on('closed', () => {
      nativeTheme.removeListener('updated', handleThemeUpdated)
      if (win === created) {
        win = undefined
        loaded = false
      }
      if (!closingProgrammatically) options.onUserClose?.()
    })

    const html = buildUpdateWindowHtml({
      platform,
      theme,
      iconDataUrl,
      initial: state,
    })
    void created.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  }

  return {
    show,
    hide: () => {
      latest = undefined
      destroyWindow()
    },
    isOpen: () => Boolean(win && !win.isDestroyed()),
    window: () => (win && !win.isDestroyed() ? win : undefined),
    dispose: () => {
      latest = undefined
      destroyWindow()
    },
  }
}
