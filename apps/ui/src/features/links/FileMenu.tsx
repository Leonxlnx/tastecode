/**
 * The right button on a named file or folder (a reply's name, a tool row, the card of changed
 * files, Changes): the four ways `open.ts` knows, each with its keys, and Copy path. A place
 * that names files takes `useFileMenu()` and spreads `menuOn(file)` on the element; the menu
 * itself is drawn only once it's first asked for, so a long chat with many names costs nothing.
 */
import { useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ChoiceMenu, type Choice } from '../../ChoiceMenu'
import { copyText } from '../../clipboard'
import { BrowserIcon, ExternalIcon, FileIcon, PathIcon } from '../../icons'
import { FolderOpenIcon } from '../../pages/NavIcons'
import { joinPath } from '../../paths'
import { REVEAL, WINDOWS } from '../../system'
import {
  openFile,
  opensInBrowser,
  opensWithApp,
  TARGET_KEYS,
  targetOf,
  type OpenFile,
  type OpenTarget,
  type Opened,
} from './open'

type Shown = { file: OpenFile; point: { x: number; y: number }; open: boolean }

const TARGETS: OpenTarget[] = ['files', 'browser', 'reveal', 'system']

/** The menu's rows for one file: only the ways that fit it. */
export function fileChoices(file: OpenFile, clickOpens = true): Choice[] {
  const rows: Record<OpenTarget, Choice | null> = {
    // A folder's Open shows it in Files' tree.
    files: { id: 'files', label: 'Open', icon: <FileIcon /> },
    browser:
      !file.masked && opensInBrowser(file)
        ? { id: 'browser', label: 'Open in Browser', icon: <BrowserIcon /> }
        : null,
    reveal: { id: 'reveal', label: REVEAL, icon: <FolderOpenIcon /> },
    // A folder is never opened by its app (on macOS an app is a folder): only shown. Words that
    // name another file (`masked`) open nothing outside the app either.
    // Only what the desktop will open: for any other file Ctrl+click shows it in its folder.
    system: opensWithApp(file)
      ? { id: 'system', label: 'Open with default app', icon: <ExternalIcon /> }
      : null,
  }
  const ways = TARGETS.flatMap((target) => {
    const row = rows[target]
    if (!row) return []
    // Where a plain click unfolds the row (a patch, a tool's output), Open has no key of its own.
    return [target === 'files' && !clickOpens ? row : { ...row, end: TARGET_KEYS[target] }]
  })
  return [...ways, { id: 'copy-path', label: 'Copy path', icon: <PathIcon /> }]
}

/**
 * Clicks and the right button for the files a place names. `onOpened` hears what went wrong
 * (a program the default app won't run, a file that's gone), where the place can say so.
 */
export function useFileMenu(
  onOpened?: (opened: Opened, file: OpenFile) => void,
  clickOpens = true,
) {
  const [shown, setShown] = useState<Shown | null>(null)
  const anchor = useRef<HTMLElement | null>(null)

  const go = (file: OpenFile, target: OpenTarget) =>
    void openFile(file, target).then((opened) => onOpened?.(opened, file))

  /** For the element that names the file: its right button opens the menu. */
  const menuOn = (file: OpenFile | ((el: HTMLElement) => OpenFile)) => ({
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      e.preventDefault()
      e.stopPropagation()
      anchor.current = e.currentTarget
      const named = typeof file === 'function' ? file(e.currentTarget) : file
      setShown({ file: named, point: { x: e.clientX, y: e.clientY }, open: true })
    },
  })

  /** A click with keys (Ctrl, Shift, both) on a place whose plain click does its own thing. */
  const keyedClick = (file: OpenFile, e: MouseEvent<HTMLElement>): boolean => {
    const target = targetOf(e)
    if (target === 'files') return false
    e.preventDefault()
    e.stopPropagation()
    go(file, target)
    return true
  }

  const menu: ReactNode = shown && (
    <ChoiceMenu
      open={shown.open}
      fromKeys={false}
      anchor={anchor}
      point={shown.point}
      label={shown.file.path.split('/').pop() || 'File'}
      width={WINDOWS ? 300 : 260}
      choices={fileChoices(shown.file, clickOpens)}
      value=""
      onPick={(id) => {
        const file = shown.file
        if (id === 'copy-path') void copyText(joinPath(file.root, file.path)).catch(() => {})
        else go(file, id as OpenTarget)
      }}
      onClose={() => setShown((now) => now && { ...now, open: false })}
    />
  )

  return { menuOn, keyedClick, open: go, menu }
}
