import { clipboard, Menu, shell, type BrowserWindow, type WebContents } from 'electron'

/**
 * The native menu of a terminal in the interface's page. The page asks for it (it knows what is
 * selected there); copying and pasting go to the terminal, which has the keyboard.
 */
export function showTerminalMenu(
  contents: WebContents,
  window: BrowserWindow | null,
  selected: boolean,
): void {
  const act = (what: 'copy' | 'paste') => () => {
    if (!contents.isDestroyed()) contents[what]()
  }
  Menu.buildFromTemplate([
    { label: 'Copy', enabled: selected, click: act('copy') },
    { label: 'Paste', click: act('paste') },
  ]).popup(window ? { window } : {})
}

/**
 * The native menu of a link, a picture or a text field of the window's own page. `openInTab`: where the window's own page opens a web
 * address in a top tab of its own (the interface's Browser tab); given for the window's page
 * only, never for a web page shown in its Browser.
 */
export function configureContextMenu(
  contents: WebContents,
  window: BrowserWindow,
  openInTab?: (url: string) => void,
): void {
  contents.on('context-menu', (_event, params) => {
    if (params.linkURL) {
      const url = params.linkURL
      const canOpen = /^https?:\/\//i.test(url)
      Menu.buildFromTemplate([
        {
          label: 'Open',
          enabled: canOpen,
          click: () => {
            if (canOpen) void shell.openExternal(url).catch(() => {})
          },
        },
        ...(openInTab
          ? [{ label: 'Open in Tab', enabled: canOpen, click: () => canOpen && openInTab(url) }]
          : []),
        { type: 'separator' },
        { label: 'Copy Link', click: () => clipboard.writeText(url) },
      ]).popup({ window })
      return
    }

    if (params.isEditable && contents === window.webContents && params.mediaType !== 'image') {
      const flags = params.editFlags
      Menu.buildFromTemplate([
        { role: 'undo', enabled: flags.canUndo },
        { role: 'redo', enabled: flags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: flags.canCut },
        { role: 'copy', enabled: flags.canCopy },
        { role: 'paste', enabled: flags.canPaste },
        { role: 'delete', enabled: flags.canDelete },
        { type: 'separator' },
        { role: 'selectAll', enabled: flags.canSelectAll },
      ]).popup({ window })
      return
    }

    if (params.mediaType !== 'image' || !params.hasImageContents) return

    Menu.buildFromTemplate([
      {
        label: 'Copy Image',
        click: () => {
          if (!contents.isDestroyed()) contents.copyImageAt(params.x, params.y)
        },
      },
    ]).popup({ window })
  })
}
