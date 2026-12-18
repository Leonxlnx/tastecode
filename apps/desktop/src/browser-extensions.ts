import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Chrome extensions for the in-app Browser. Each lives unpacked in a folder of its own inside
 * the app's data folder (`browser-extensions/<folder>`), copied there when the user adds it,
 * and is loaded into the Browser's session only (never the app's own window) at start and
 * whenever it is turned on. Which ones are off is kept next to them in `state.json`.
 *
 * Electron runs a subset of the extension APIs (electronjs.org/docs/latest/api/extensions):
 * content scripts, a background script, chrome.runtime messaging, storage, scripting, parts
 * of tabs and management, devtools panels, and webRequest (but the
 * Browser's own onBeforeRequest guard takes precedence, so an extension's blocking
 * onBeforeRequest does not run). Toolbar buttons and their pop-ups, context menus,
 * declarativeNetRequest, the Chrome Web Store and packed .crx files are not there.
 */
export type BrowserExtensionInfo = {
  /** The folder inside browser-extensions: the stable name the window uses. */
  folder: string
  name: string
  version: string
  description: string
  enabled: boolean
  /** Why it did not load, when it did not. */
  error?: string
}

/** The part of Electron's `session.extensions` used here. */
export type ExtensionHost = {
  loadExtension(folder: string, options?: { allowFileAccess?: boolean }): Promise<{ id: string }>
  removeExtension(id: string): void
}

type Manifest = { name: string; version: string; description: string }

const STATE_FILE = 'state.json'
const MAX_FILES = 5_000
const MAX_BYTES = 200 * 1024 * 1024

/** Reads a folder's manifest.json: name and version, with `__MSG_x__` names resolved. */
export async function readManifest(folder: string): Promise<Manifest> {
  let raw: unknown
  try {
    raw = JSON.parse(stripBom(await readFile(path.join(folder, 'manifest.json'), 'utf8')))
  } catch {
    throw new Error('This folder has no readable manifest.json.')
  }
  if (typeof raw !== 'object' || raw === null) throw new Error('manifest.json is not an object.')
  const manifest = raw as Record<string, unknown>
  const version = manifest['manifest_version']
  if (version !== 2 && version !== 3) {
    throw new Error('manifest.json names no manifest_version 2 or 3.')
  }
  if (typeof manifest['name'] !== 'string' || manifest['name'].trim() === '') {
    throw new Error('manifest.json has no name.')
  }
  const locale = typeof manifest['default_locale'] === 'string' ? manifest['default_locale'] : ''
  const messages = locale ? await readMessages(folder, locale) : {}
  const text = (value: unknown) =>
    typeof value === 'string'
      ? value.replace(
          /^__MSG_(\w+)__$/,
          (whole, key: string) => messages[key.toLowerCase()] ?? whole,
        )
      : ''
  return {
    name: text(manifest['name']).slice(0, 120),
    version: typeof manifest['version'] === 'string' ? manifest['version'].slice(0, 40) : '',
    description: text(manifest['description']).slice(0, 300),
  }
}

async function readMessages(folder: string, locale: string): Promise<Record<string, string>> {
  if (!/^[\w-]{1,20}$/.test(locale)) return {}
  try {
    const raw: unknown = JSON.parse(
      stripBom(await readFile(path.join(folder, '_locales', locale, 'messages.json'), 'utf8')),
    )
    const out: Record<string, string> = {}
    if (typeof raw !== 'object' || raw === null) return out
    for (const [key, value] of Object.entries(raw)) {
      const message = (value as { message?: unknown } | null)?.message
      if (typeof message === 'string') out[key.toLowerCase()] = message
    }
    return out
  } catch {
    return {}
  }
}

const stripBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

/** A folder name for a new extension: its name, made safe, and a short random tail. */
export function extensionFolderName(name: string): string {
  const safe = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `${safe || 'extension'}-${randomUUID().slice(0, 8)}`
}

/** Counts files and bytes under a folder, refusing links and anything past the limits. */
async function measure(folder: string): Promise<void> {
  let files = 0
  let bytes = 0
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile()) {
        files++
        bytes += (await lstat(full)).size
      }
      if (files > MAX_FILES || bytes > MAX_BYTES) {
        throw new Error('This folder is too big for an extension (5,000 files or 200 MB at most).')
      }
    }
  }
  await walk(folder)
}

export class BrowserExtensions {
  private readonly loaded = new Map<string, string>()
  private readonly errors = new Map<string, string>()
  private disabled: Set<string> | undefined
  /** Set by unloadForQuit: from then on nothing is loaded into the session. */
  private quitting = false

  constructor(
    private readonly root: string,
    private readonly host: () => ExtensionHost,
  ) {}

  /** Whether any extension was ever added: the session is only made at start when one was. */
  async any(): Promise<boolean> {
    return (await this.folders()).length > 0
  }

  /** Loads every extension that is on. Each one that fails says why in the list. */
  async loadAll(): Promise<void> {
    const disabled = await this.disabledSet()
    for (const folder of await this.folders()) {
      if (!disabled.has(folder)) await this.load(folder)
    }
  }

  async list(): Promise<BrowserExtensionInfo[]> {
    const disabled = await this.disabledSet()
    const out: BrowserExtensionInfo[] = []
    for (const folder of await this.folders()) {
      const enabled = !disabled.has(folder)
      try {
        const manifest = await readManifest(path.join(this.root, folder))
        const error = this.errors.get(folder)
        out.push({ folder, ...manifest, enabled, ...(error ? { error } : {}) })
      } catch (cause) {
        out.push({
          folder,
          name: folder,
          version: '',
          description: '',
          enabled,
          error: message(cause),
        })
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Copies an unpacked extension into the extensions folder and loads it. */
  async add(source: string): Promise<BrowserExtensionInfo[]> {
    const manifest = await readManifest(source)
    await measure(source)
    const folder = extensionFolderName(manifest.name)
    const target = path.join(this.root, folder)
    await mkdir(this.root, { recursive: true })
    try {
      await cp(source, target, {
        recursive: true,
        // Links are left out: an extension is only what is inside its own folder.
        filter: async (from) => !(await lstat(from)).isSymbolicLink(),
      })
    } catch (cause) {
      await rm(target, { recursive: true, force: true })
      throw cause
    }
    await this.load(folder)
    return this.list()
  }

  async setEnabled(folder: unknown, enabled: unknown): Promise<BrowserExtensionInfo[]> {
    const known = await this.known(folder)
    if (typeof enabled !== 'boolean') throw new Error('Invalid extension state')
    const disabled = await this.disabledSet()
    if (enabled) {
      disabled.delete(known)
      await this.saveState()
      await this.load(known)
    } else {
      disabled.add(known)
      await this.saveState()
      this.unload(known)
    }
    return this.list()
  }

  async remove(folder: unknown): Promise<BrowserExtensionInfo[]> {
    const known = await this.known(folder)
    this.unload(known)
    await rm(path.join(this.root, known), { recursive: true, force: true })
    const disabled = await this.disabledSet()
    if (disabled.delete(known)) await this.saveState()
    this.errors.delete(known)
    return this.list()
  }

  /**
   * The app is quitting: takes every extension out of the session at once and loads none
   * after this. Electron ends the main process with an access violation when it tears the
   * session down while an extension's background service worker is still registering or
   * starting (seen on Windows with Electron 43.4.0: exit code 0xC0000005 and child processes
   * left behind). Taking the extension out first ends its worker while the session is still
   * whole. Nothing on disk changes: the next start loads the same extensions again.
   */
  unloadForQuit(): void {
    this.quitting = true
    for (const folder of this.loaded.keys()) this.unload(folder)
  }

  private async load(folder: string): Promise<void> {
    if (this.quitting || this.loaded.has(folder)) return
    this.errors.delete(folder)
    try {
      const extension = await this.host().loadExtension(path.join(this.root, folder))
      this.loaded.set(folder, extension.id)
    } catch (cause) {
      this.errors.set(folder, message(cause))
      return
    }
    // A load that only finished after the quit began goes out again, for the same reason.
    if (this.quitting) this.unload(folder)
  }

  private unload(folder: string): void {
    const id = this.loaded.get(folder)
    if (id === undefined) return
    this.loaded.delete(folder)
    try {
      this.host().removeExtension(id)
    } catch (cause) {
      console.warn('[browser] could not unload an extension', cause)
    }
  }

  /** The folder name only if it is one of the extensions: never a path from the window. */
  private async known(folder: unknown): Promise<string> {
    if (typeof folder !== 'string' || !(await this.folders()).includes(folder)) {
      throw new Error('Unknown extension')
    }
    return folder
  }

  private async folders(): Promise<string[]> {
    try {
      const entries = await readdir(this.root, { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return []
    }
  }

  private async disabledSet(): Promise<Set<string>> {
    if (this.disabled) return this.disabled
    try {
      const raw: unknown = JSON.parse(await readFile(path.join(this.root, STATE_FILE), 'utf8'))
      const list = (raw as { disabled?: unknown } | null)?.disabled
      this.disabled = new Set(
        Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : [],
      )
    } catch {
      this.disabled = new Set()
    }
    return this.disabled
  }

  private async saveState(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await writeFile(
      path.join(this.root, STATE_FILE),
      JSON.stringify({ version: 1, disabled: [...(await this.disabledSet())] }, null, 2),
    )
  }
}

function message(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause)
  return text.slice(0, 300)
}
