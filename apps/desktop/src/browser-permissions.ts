import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * What a page in the in-app Browser may ask for. Camera, microphone and notifications are
 * asked of the user, as a browser does; every other permission stays refused, as before.
 * A decision is kept per site (origin) in the app's data folder, so a site asks once.
 */
export type SitePermission = 'camera' | 'microphone' | 'notifications'
export type SiteDecision = 'allow' | 'block'
export type SitePermissions = Partial<Record<SitePermission, SiteDecision>>

/** What the user answered: whether the site may, and whether to keep the answer. */
export type SiteAnswer = { allow: boolean; remember: boolean }

/** The kinds a permission request names; undefined for one that is always refused. */
export function requestedPermissions(
  permission: string,
  details: { mediaTypes?: readonly string[] } | undefined,
): SitePermission[] | undefined {
  if (permission === 'notifications') return ['notifications']
  if (permission !== 'media') return undefined
  const types = details?.mediaTypes ?? []
  const kinds: SitePermission[] = []
  if (types.includes('video')) kinds.push('camera')
  if (types.includes('audio')) kinds.push('microphone')
  // A request for nothing known (screen capture comes as its own permission) is refused.
  return kinds.length > 0 && kinds.length === types.length ? kinds : undefined
}

/** The kind a synchronous permission check names; undefined for one that is always refused. */
export function checkedPermission(
  permission: string,
  details: { mediaType?: string | undefined } | undefined,
): SitePermission | undefined {
  if (permission === 'notifications') return 'notifications'
  if (permission !== 'media') return undefined
  if (details?.mediaType === 'video') return 'camera'
  if (details?.mediaType === 'audio') return 'microphone'
  return undefined
}

/** The site a decision belongs to: an https origin, or a loopback http one (dev servers). */
export function siteOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    return parsed.origin === 'null' ? undefined : parsed.origin
  } catch {
    return undefined
  }
}

const MAX_SITES = 500
const KINDS: readonly SitePermission[] = ['camera', 'microphone', 'notifications']

/** The decisions kept on disk, read once and written whole after each change. */
export class SitePermissionStore {
  private sites: Map<string, SitePermissions> | undefined

  constructor(private readonly file: string) {}

  get(site: string, kind: SitePermission): SiteDecision | undefined {
    return this.load().get(site)?.[kind]
  }

  set(site: string, kinds: readonly SitePermission[], decision: SiteDecision): void {
    const sites = this.load()
    const kept = { ...sites.get(site) }
    for (const kind of kinds) kept[kind] = decision
    // The newest decision goes last, so the oldest site is the one dropped at the cap.
    sites.delete(site)
    sites.set(site, kept)
    while (sites.size > MAX_SITES) sites.delete(sites.keys().next().value!)
    this.save()
  }

  /** Forgets one site's decisions, or every site's. */
  forget(site?: string): void {
    const sites = this.load()
    if (site === undefined) sites.clear()
    else sites.delete(site)
    this.save()
  }

  list(): { site: string; permissions: SitePermissions }[] {
    return [...this.load()].map(([site, permissions]) => ({
      site,
      permissions: { ...permissions },
    }))
  }

  private load(): Map<string, SitePermissions> {
    if (this.sites) return this.sites
    this.sites = new Map()
    try {
      const saved: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      const entries =
        typeof saved === 'object' && saved !== null && 'sites' in saved ? saved.sites : undefined
      if (typeof entries === 'object' && entries !== null && !Array.isArray(entries)) {
        for (const [site, value] of Object.entries(entries)) {
          if (siteOf(site) !== site || typeof value !== 'object' || value === null) continue
          const permissions: SitePermissions = {}
          for (const kind of KINDS) {
            const decision = (value as Record<string, unknown>)[kind]
            if (decision === 'allow' || decision === 'block') permissions[kind] = decision
          }
          this.sites.set(site, permissions)
        }
      }
    } catch {
      // No file yet, or one this version cannot read: every site asks again.
    }
    return this.sites
  }

  private save(): void {
    const sites = Object.fromEntries(this.load())
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      const temporary = `${this.file}.tmp`
      writeFileSync(temporary, JSON.stringify({ version: 1, sites }, null, 2), { mode: 0o600 })
      renameSync(temporary, this.file)
    } catch (error) {
      console.warn('[browser] could not save site permissions', error)
    }
  }
}

export type BrowserPermissionRequest = {
  /** The page's address, or the frame's that asked. */
  url: string | undefined
  isMainFrame: boolean
  /** An agent drives the tab: it is never asked and never given anything. */
  agentDriven: boolean
  /** The tab that asks (Electron's webContents), so the question shows over its window. */
  from?: unknown
}

export type BrowserPermissions = {
  check(
    permission: string,
    origin: string,
    details: { mediaType?: string | undefined },
    agentDriven: boolean,
  ): boolean
  request(
    permission: string,
    details: { mediaTypes?: readonly string[] } | undefined,
    request: BrowserPermissionRequest,
  ): Promise<boolean>
}

/**
 * Asks the user for camera, microphone and notifications, one question at a time; the same
 * question from a site while it is open shares that answer. Only a page's own top frame is
 * asked for: an embedded frame from another site is refused, so a site can't borrow a
 * decision. `usable` says whether the computer lets the app use a kind at all (macOS
 * privacy settings); `ask` shows the question.
 */
export function createBrowserPermissions(options: {
  store: SitePermissionStore
  ask: (site: string, kinds: readonly SitePermission[], from?: unknown) => Promise<SiteAnswer>
  /** Kinds this build can't give at all: refused without asking. */
  unavailable?: readonly SitePermission[]
  usable?: (kinds: readonly SitePermission[]) => Promise<boolean>
}): BrowserPermissions {
  const asking = new Map<string, Promise<boolean>>()
  let queue: Promise<unknown> = Promise.resolve()

  const decide = async (
    site: string,
    kinds: readonly SitePermission[],
    from: unknown,
  ): Promise<boolean> => {
    const kept = kinds.map((kind) => options.store.get(site, kind))
    if (kept.includes('block')) return false
    const open = kinds.filter((_, index) => kept[index] !== 'allow')
    if (open.length > 0) {
      const answer = await options.ask(site, open, from)
      if (answer.remember) options.store.set(site, open, answer.allow ? 'allow' : 'block')
      if (!answer.allow) return false
    }
    return options.usable ? options.usable(kinds) : true
  }

  return {
    check(permission, origin, details, agentDriven) {
      if (agentDriven) return false
      const kind = checkedPermission(permission, details)
      if (kind && options.unavailable?.includes(kind)) return false
      const site = siteOf(origin)
      return !!kind && !!site && options.store.get(site, kind) === 'allow'
    },
    request(permission, details, request) {
      const kinds = requestedPermissions(permission, details)
      const site = siteOf(request.url)
      if (!kinds || !site || request.agentDriven || !request.isMainFrame) {
        return Promise.resolve(false)
      }
      if (kinds.some((kind) => options.unavailable?.includes(kind))) return Promise.resolve(false)
      const key = `${site} ${kinds.join(',')}`
      const pending = asking.get(key)
      if (pending) return pending
      const next = queue.then(() => decide(site, kinds, request.from)).catch(() => false)
      queue = next
      asking.set(key, next)
      void next.finally(() => asking.delete(key))
      return next
    },
  }
}

/** The question the user is asked, e.g. "example.com wants to use your camera and microphone". */
export function permissionQuestion(site: string, kinds: readonly SitePermission[]): string {
  const host = new URL(site).host
  if (kinds.length === 1 && kinds[0] === 'notifications')
    return `${host} wants to show notifications`
  const media = kinds.filter((kind) => kind !== 'notifications')
  return `${host} wants to use your ${media.join(' and ')}`
}
