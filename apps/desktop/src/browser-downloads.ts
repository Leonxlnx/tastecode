import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { BrowserDownloadMessage, BrowserDownloadState } from './browser-download-message.js'

/**
 * Files a page in the in-app Browser downloads go straight to the user's Downloads folder, as
 * in a browser: no save dialog, a free name ("report (1).pdf" when "report.pdf" is taken),
 * and the window that shows the page hears how each one goes, so the Browser can list it.
 * A download is never opened by the app; the user can show it in its folder or cancel it.
 */
/** The part of Electron's DownloadItem used here. */
export type DownloadItemLike = {
  getFilename(): string
  setSavePath(path: string): void
  getReceivedBytes(): number
  getTotalBytes(): number
  cancel(): void
  on(
    event: 'updated',
    listener: (event: unknown, state: 'progressing' | 'interrupted') => void,
  ): unknown
  on(
    event: 'done',
    listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void,
  ): unknown
}

/** The window a download is reported to. */
export type DownloadEmbedder = {
  isDestroyed(): boolean
  send(channel: 'harness:browserDownload', message: BrowserDownloadMessage): void
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i
const MAX_NAME = 180
const MAX_KEPT = 100
const UPDATE_MS = 250

/** A file name that is safe on every system: no folders, no reserved or invisible parts. */
export function downloadFileName(suggested: string): string {
  const base = suggested.split(/[\\/]/).pop() ?? ''
  // Control characters and the ones Windows forbids in a name become "_".
  let name = [...base]
    .map((char) => {
      const code = char.charCodeAt(0)
      return code < 32 || code === 127 || '<>:"|?*'.includes(char) ? '_' : char
    })
    .join('')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .trim()
  if (RESERVED.test(name)) name = `_${name}`
  if (name.length > MAX_NAME) {
    const extension = path.extname(name).slice(0, 20)
    name = name.slice(0, MAX_NAME - extension.length) + extension
  }
  return name || 'download'
}

/** The first free path for a name in a folder: "name.ext", then "name (1).ext", and so on. */
export function freeDownloadPath(
  directory: string,
  name: string,
  taken: (candidate: string) => boolean,
): string {
  const extension = path.extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let n = 0; n < 10_000; n++) {
    const candidate = path.join(directory, n === 0 ? name : `${stem} (${n})${extension}`)
    if (!taken(candidate)) return candidate
  }
  return path.join(directory, `${stem} (${randomUUID()})${extension}`)
}

type Entry = {
  item: DownloadItemLike
  path: string
  embedder: DownloadEmbedder
  /** Says how it ended, once it has. */
  finished?: () => void
}

export class BrowserDownloads {
  private readonly entries = new Map<string, Entry>()
  /** Paths given to downloads still running: a second one never gets the same name. */
  private readonly reserved = new Set<string>()

  constructor(
    private readonly options: {
      directory: () => string
      exists?: (candidate: string) => boolean
      now?: () => number
    },
  ) {}

  /** Takes a download a page started; `embedder` is the window that shows that page. */
  start(item: DownloadItemLike, embedder: DownloadEmbedder | undefined): void {
    const exists = this.options.exists ?? existsSync
    const now = this.options.now ?? Date.now
    const name = downloadFileName(item.getFilename())
    const target = freeDownloadPath(
      this.options.directory(),
      name,
      (candidate) => this.reserved.has(candidate) || exists(candidate),
    )
    item.setSavePath(target)
    if (!embedder) return
    const id = randomUUID()
    const entry: Entry = { item, path: target, embedder }
    this.reserved.add(target)
    this.entries.set(id, entry)
    this.trim()

    const shownName = path.basename(target)
    const send = (message: BrowserDownloadMessage) => {
      if (!embedder.isDestroyed()) embedder.send('harness:browserDownload', message)
    }
    const messageOf = (state: BrowserDownloadState): BrowserDownloadMessage => ({
      id,
      name: shownName,
      state,
      received: item.getReceivedBytes(),
      total: item.getTotalBytes(),
    })
    const report = (state: BrowserDownloadState) => send(messageOf(state))
    let last = 0
    item.on('updated', (_event, state) => {
      const at = now()
      if (state === 'progressing' && at - last < UPDATE_MS) return
      last = at
      report(state)
    })
    item.on('done', (_event, state) => {
      // Kept as it was: Electron's item can't be asked any more once it is done.
      const ended = messageOf(state)
      entry.finished = () => send(ended)
      this.reserved.delete(target)
      entry.finished()
    })
    report('progressing')
  }

  /**
   * Shows a finished download in its folder, or cancels one still running (a finished one says
   * again how it ended: the window that asks missed it). Only the window that was told about a
   * download may act on it.
   */
  act(
    id: unknown,
    action: unknown,
    from: DownloadEmbedder,
    showItemInFolder: (file: string) => void,
  ): void {
    if (typeof id !== 'string' || (action !== 'show' && action !== 'cancel')) {
      throw new Error('Invalid download action')
    }
    const entry = this.entries.get(id)
    if (!entry || entry.embedder !== from) throw new Error('Unknown download')
    if (action === 'cancel') {
      if (entry.finished) entry.finished()
      else entry.item.cancel()
      return
    }
    const exists = this.options.exists ?? existsSync
    if (entry.finished && exists(entry.path)) showItemInFolder(entry.path)
  }

  private trim(): void {
    for (const [id, entry] of this.entries) {
      if (this.entries.size <= MAX_KEPT) return
      if (entry.finished) this.entries.delete(id)
    }
  }
}
