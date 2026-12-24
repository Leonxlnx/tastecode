import type { BrowserWindow, ContextMenuParams, WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { configureContextMenu, showTerminalMenu } from './context-menu.js'

const { buildFromTemplate, popup } = vi.hoisted(() => ({
  buildFromTemplate: vi.fn(),
  popup: vi.fn(),
}))
vi.mock('electron', () => ({ Menu: { buildFromTemplate }, shell: { openExternal: vi.fn() } }))

describe('native context menu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    buildFromTemplate.mockReturnValue({ popup })
  })

  function setup(guest = false) {
    const contents = { on: vi.fn(), isDestroyed: vi.fn(() => false), copyImageAt: vi.fn() }
    const window = { webContents: guest ? {} : contents } as BrowserWindow
    configureContextMenu(contents as unknown as WebContents, window)
    const open = (params: Partial<ContextMenuParams>) => contents.on.mock.calls[0]![1]({}, params)
    return { contents, window, open }
  }

  const editFlags = {
    canUndo: true,
    canRedo: false,
    canCut: false,
    canCopy: false,
    canPaste: true,
    canDelete: false,
    canSelectAll: true,
    canEditRichly: false,
  }

  it('offers paste without a selection and uses the current edit state on each right-click', () => {
    const { window, open } = setup()
    open({ isEditable: true, editFlags })
    expect(popup).toHaveBeenCalledWith({ window })
    expect(buildFromTemplate).toHaveBeenCalledWith([
      { role: 'undo', enabled: true },
      { role: 'redo', enabled: false },
      { type: 'separator' },
      { role: 'cut', enabled: false },
      { role: 'copy', enabled: false },
      { role: 'paste', enabled: true },
      { role: 'delete', enabled: false },
      { type: 'separator' },
      { role: 'selectAll', enabled: true },
    ])
    open({
      isEditable: true,
      editFlags: { ...editFlags, canCopy: true, canCut: true, canDelete: true, canPaste: false },
    })
    expect(buildFromTemplate).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        { role: 'cut', enabled: true },
        { role: 'copy', enabled: true },
        { role: 'paste', enabled: false },
        { role: 'delete', enabled: true },
      ]),
    )
  })

  it('leaves editable fields in embedded pages alone', () => {
    setup(true).open({ isEditable: true, editFlags })
    expect(buildFromTemplate).not.toHaveBeenCalled()
  })

  it('copies the clicked image from its own contents through a native menu', () => {
    const { contents, window, open } = setup()
    open({ mediaType: 'image', hasImageContents: true, x: 42, y: 73 })
    expect(popup).toHaveBeenCalledWith({ window })
    expect(contents.copyImageAt).not.toHaveBeenCalled()
    const item = buildFromTemplate.mock.calls[0]![0][0]
    expect(item.label).toBe('Copy Image')
    item.click()
    expect(contents.copyImageAt).toHaveBeenCalledWith(42, 73)
  })

  it.each([
    { mediaType: 'image', hasImageContents: false },
    { mediaType: 'none', hasImageContents: false },
    { mediaType: 'video', hasImageContents: true },
  ] as const)('leaves other targets alone: %j', (params) => {
    setup().open(params)
    expect(buildFromTemplate).not.toHaveBeenCalled()
  })

  it('ignores a menu action after the preview closes', () => {
    const { contents, open } = setup()
    open({ mediaType: 'image', hasImageContents: true, x: 42, y: 73 })
    contents.isDestroyed.mockReturnValue(true)
    buildFromTemplate.mock.calls[0]![0][0].click()
    expect(contents.copyImageAt).not.toHaveBeenCalled()
  })

  it('copies and pastes in a terminal, and copies only what is selected', () => {
    const window = {} as BrowserWindow
    const contents = { isDestroyed: () => false, copy: vi.fn(), paste: vi.fn() }
    showTerminalMenu(contents as unknown as WebContents, window, true)
    const [copy, paste] = buildFromTemplate.mock.calls[0]![0]
    expect([copy.label, copy.enabled, paste.label]).toEqual(['Copy', true, 'Paste'])
    copy.click()
    paste.click()
    expect(contents.copy).toHaveBeenCalledOnce()
    expect(contents.paste).toHaveBeenCalledOnce()
    expect(popup).toHaveBeenCalledWith({ window })

    showTerminalMenu(contents as unknown as WebContents, window, false)
    expect(buildFromTemplate.mock.calls[1]![0][0].enabled).toBe(false)
  })

  describe('of a link', () => {
    const labels = () =>
      (buildFromTemplate.mock.calls[0]![0] as { label?: string }[]).map((item) => item.label)

    it('offers Open in Tab only where the window gave a way to open one', () => {
      const contents = { on: vi.fn() }
      configureContextMenu(contents as unknown as WebContents, {} as BrowserWindow)
      contents.on.mock.calls[0]![1]({}, { linkURL: 'https://example.com/' })
      expect(labels()).toEqual(['Open', undefined, 'Copy Link'])
    })

    it('opens a web address in a tab through the window', () => {
      const contents = { on: vi.fn() }
      const openInTab = vi.fn()
      configureContextMenu(contents as unknown as WebContents, {} as BrowserWindow, openInTab)
      contents.on.mock.calls[0]![1]({}, { linkURL: 'https://example.com/a' })
      expect(labels()).toEqual(['Open', 'Open in Tab', undefined, 'Copy Link'])
      const item = buildFromTemplate.mock.calls[0]![0][1]
      expect(item.enabled).toBe(true)
      item.click()
      expect(openInTab).toHaveBeenCalledWith('https://example.com/a')
    })

    it('never opens another kind of address in a tab', () => {
      const contents = { on: vi.fn() }
      const openInTab = vi.fn()
      configureContextMenu(contents as unknown as WebContents, {} as BrowserWindow, openInTab)
      contents.on.mock.calls[0]![1]({}, { linkURL: 'file:///C:/Windows/notepad.exe' })
      const item = buildFromTemplate.mock.calls[0]![0][1]
      expect(item.enabled).toBe(false)
      item.click()
      expect(openInTab).not.toHaveBeenCalled()
    })
  })
})
