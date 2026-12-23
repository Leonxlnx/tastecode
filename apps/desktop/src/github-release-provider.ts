import { PRODUCT_NAME } from '@harness/contracts/product'
import type { AppUpdater, ResolvedUpdateFileInfo, UpdateInfo } from 'electron-updater'
import { Provider, type ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import { eq, gt, lte, rcompare, valid } from 'semver'
import { z } from 'zod'
import type { PreviewFeed } from './preview-channel.js'

export const releaseRepository = 'Leonxlnx/tastecode'
const releasePage = `https://github.com/${releaseRepository}/releases`
const releaseApi = `https://api.github.com/repos/${releaseRepository}/releases`
const FEED_ENTRIES = 10
const RELEASE_LIST_TTL = 24 * 60 * 60 * 1000
const tagLink = new RegExp(`href="${releasePage.replaceAll('.', '\\.')}/tag/([^"?#]+)"`, 'g')
const assetSchema = z.object({
  name: z.string(),
  state: z.literal('uploaded'),
  size: z
    .number()
    .int()
    .positive()
    .max(4 * 1024 ** 3),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  browser_download_url: z.string().url(),
})
const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  published_at: z.string().datetime({ offset: true }).nullable(),
  assets: z.array(z.unknown()),
})
type Release = z.infer<typeof releaseSchema>
export type ReleaseAsset = z.infer<typeof assetSchema>
export type AssetUpdateInfo = UpdateInfo & { asset: ReleaseAsset }
export type ReleaseFetch = (url: string, init?: RequestInit) => Promise<Response>
export type ReleaseProviderOptions = {
  provider: 'custom'
  fetch?: ReleaseFetch
  /** A developer build's private feed, asked before the public one. */
  preview?: PreviewFeed
  /**
   * Carries the token to api.github.com. Node's fetch, not the browser session:
   * `redirect: 'manual'` must hand back the real redirect so the signed asset
   * URL is fetched without the token.
   */
  previewFetch?: ReleaseFetch
}
type InstalledVersion = Pick<AppUpdater, 'currentVersion'>

/** GitHub asked for the next release lookup to wait until `retryAt`. */
export class UpdateCheckDeferredError extends Error {
  constructor(readonly retryAt: number) {
    const minutes = Math.max(1, Math.ceil((retryAt - Date.now()) / 60_000))
    super(
      `GitHub is limiting update checks from this network. ${PRODUCT_NAME} will try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    )
    this.name = 'UpdateCheckDeferredError'
  }
}

/** The private feed was asked and gave no answer; `reason` is what the person may read. */
class PreviewFeedUnansweredError extends Error {
  constructor(readonly reason: Error) {
    super(reason.message)
  }
}

// GitHub's rate limit windows last an hour at most.
const MAX_DEFERRAL = 60 * 60 * 1000

/** When a rate-limited response says the next request may succeed. */
export function deferredUntil(response: Response, now = Date.now()): number | undefined {
  if (response.status !== 403 && response.status !== 429) return undefined
  const wait = (milliseconds: number) => now + Math.min(Math.max(milliseconds, 0), MAX_DEFERRAL)
  const retryAfter = Number(response.headers.get('retry-after'))
  if (Number.isFinite(retryAfter) && retryAfter > 0) return wait(retryAfter * 1000)
  if (response.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(response.headers.get('x-ratelimit-reset'))
    // The reset is a moment on GitHub's clock; measure it against GitHub's own
    // Date header so a wrong local clock neither waits a day nor retries early.
    const answered = Date.parse(response.headers.get('date') ?? '')
    if (Number.isFinite(reset) && reset > 0)
      return wait(reset * 1000 - (Number.isFinite(answered) ? answered : now))
  }
  return response.status === 429 ? wait(60_000) : undefined
}

function versionFromTag(tag: string): string | undefined {
  const version = tag.replace(/^v/, '')
  return valid(version) ? version : undefined
}

/** Tags in GitHub's release feed: published releases and bare tags, newest ten first. */
export function feedTags(feed: string): string[] {
  const tags: string[] = []
  for (const [, encoded] of feed.matchAll(tagLink)) {
    try {
      tags.push(decodeURIComponent(encoded!))
    } catch {
      // A malformed escape cannot name a tag TasteCode released.
    }
  }
  return tags
}

/** Tags of versions above `current`, highest version first. */
export function newerTags(tags: string[], current: string): string[] {
  const newer = new Map<string, string>()
  for (const tag of tags) {
    const version = versionFromTag(tag)
    if (version && gt(version, current) && !newer.has(version)) newer.set(version, tag)
  }
  return [...newer.keys()].sort(rcompare).map((version) => newer.get(version)!)
}

/** Published releases of the app, highest version first. */
function publishedReleases(rows: unknown[]): Release[] {
  return rows
    .map((row) => releaseSchema.parse(row))
    .filter((release) => !release.draft && release.published_at && versionFromTag(release.tag_name))
    .sort((a, b) => rcompare(versionFromTag(a.tag_name)!, versionFromTag(b.tag_name)!))
}

export function selectLatestRelease(rows: unknown[]): Release {
  const latest = publishedReleases(rows)[0]
  if (!latest) throw new Error(`No published ${PRODUCT_NAME} release is available.`)
  return latest
}

/** The installer of one version for one computer, as the release build names it. */
function installerName(version: string, platform: string, arch: string): string {
  const target = platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : undefined
  if (!target) throw new Error('App updates are supported on Windows and macOS.')
  return `TasteCode-${version}-${target}-${arch}.${target === 'mac' ? 'dmg' : 'exe'}`
}

function hasAsset(release: Release, matches: (name: string) => boolean): boolean {
  return release.assets.some(
    (asset) =>
      typeof asset === 'object' &&
      asset !== null &&
      'name' in asset &&
      typeof asset.name === 'string' &&
      matches(asset.name),
  )
}

/**
 * The newest preview release for this computer. The team often builds for one system first, so
 * a release that carries only another system's installer is passed over. Undefined when none has
 * one for this computer. A newest release without any installer is broken, not passed over.
 */
function latestPreviewFor(rows: unknown[], platform: string, arch: string): Release | undefined {
  const releases = publishedReleases(rows)
  const own = releases.find((release) =>
    hasAsset(
      release,
      (name) => name === installerName(versionFromTag(release.tag_name)!, platform, arch),
    ),
  )
  const newest = releases[0]
  if (own || !newest) return own
  return hasAsset(newest, (name) => /-(?:mac|win)-\w+\.(?:dmg|exe)$/.test(name))
    ? undefined
    : newest
}

export function releaseUpdateInfo(
  release: Release,
  platform: string,
  arch: string,
  repository = releaseRepository,
): AssetUpdateInfo {
  const version = versionFromTag(release.tag_name)
  if (!version || !release.published_at) throw new Error('Invalid release version or date.')
  const name = installerName(version, platform, arch)
  const matches = release.assets.filter(
    (asset) =>
      typeof asset === 'object' && asset !== null && 'name' in asset && asset.name === name,
  )
  if (matches.length !== 1) throw new Error(`The newest release is missing ${name}.`)
  const asset = assetSchema.parse(matches[0])
  const expected = `https://github.com/${repository}/releases/download/${encodeURIComponent(release.tag_name)}/${encodeURIComponent(name)}`
  if (asset.browser_download_url !== expected)
    throw new Error(`The update asset URL does not match the ${PRODUCT_NAME} release.`)
  // GitHub supplies SHA-256, not electron-updater's required SHA-512. The download
  // adapter verifies SHA-256 first, then supplies real SHA-512 metadata locally.
  return { version, releaseDate: release.published_at, files: [], path: '', sha512: '', asset }
}

export function assetFromUpdateInfo(info: UpdateInfo): ReleaseAsset {
  if (!('asset' in info)) throw new Error('Missing GitHub update asset.')
  return assetSchema.parse(info.asset)
}

/** Where an update's bytes come from, and the fetch that may get them. */
export type AssetSource = { url: string; fetch: ReleaseFetch }

/** A private preview release: its asset is fetched through the API, with the token. */
export type PreviewUpdateInfo = AssetUpdateInfo & { previewAsset: string }

const apiVersion = { 'X-GitHub-Api-Version': '2022-11-28' }

/**
 * The API address of a preview asset in `repository`. Only this address ever
 * receives the token; GitHub answers it with a redirect to signed storage.
 */
export function previewAssetUrl(release: Release, name: string, repository: string): string {
  const prefix = `https://api.github.com/repos/${repository}/releases/assets/`
  const match = release.assets.find(
    (asset) =>
      typeof asset === 'object' && asset !== null && 'name' in asset && asset.name === name,
  )
  const url = typeof match === 'object' && match !== null && 'url' in match ? match.url : undefined
  if (typeof url !== 'string' || !url.startsWith(prefix) || !/^\d+$/.test(url.slice(prefix.length)))
    throw new Error(`The update asset URL does not match the ${PRODUCT_NAME} release.`)
  return url
}

function previewAssetOf(info: UpdateInfo): string | undefined {
  return 'previewAsset' in info && typeof info.previewAsset === 'string'
    ? info.previewAsset
    : undefined
}

export class GitHubReleaseProvider extends Provider<UpdateInfo> {
  private readonly platform: string
  private readonly fetch: ReleaseFetch
  private releaseList: { checkedAt: number; latest: UpdateInfo } | undefined
  readonly #preview: PreviewFeed | undefined
  readonly #previewFetch: ReleaseFetch
  // The token of the check whose private answer may be downloaded next. A
  // private field, so no log, JSON or state object can reach it, and it is
  // replaced at every check.
  #previewToken: string | undefined

  constructor(
    options: ReleaseProviderOptions,
    private readonly installed: InstalledVersion,
    runtime: ProviderRuntimeOptions,
  ) {
    super({ ...runtime, isUseMultipleRangeRequest: false })
    this.platform = runtime.platform
    this.fetch = options.fetch ?? fetch
    this.#preview = options.preview
    this.#previewFetch = options.previewFetch ?? fetch
  }

  /**
   * Where the bytes of `info` come from and the fetch that may get them. A
   * public release downloads exactly as before. A preview asset asks the API
   * with the token, without following the redirect, then fetches the signed
   * storage address through the normal session without the token.
   */
  assetSource(info: UpdateInfo, publicFetch: ReleaseFetch): AssetSource {
    const asset = assetFromUpdateInfo(info)
    const apiUrl = previewAssetOf(info)
    if (!apiUrl) return { url: asset.browser_download_url, fetch: publicFetch }
    const token = this.#previewToken
    const previewFetch = this.#previewFetch
    return {
      url: apiUrl,
      fetch: async (url, init) => {
        const refused = (status: number) =>
          new Error(`GitHub answered the update download with HTTP ${status}.`)
        if (!token || url !== apiUrl) throw refused(401)
        let response: Response
        try {
          response = await previewFetch(apiUrl, {
            headers: {
              Accept: 'application/octet-stream',
              Authorization: `Bearer ${token}`,
              ...apiVersion,
            },
            redirect: 'manual',
            ...(init?.signal ? { signal: init.signal } : {}),
          })
        } catch {
          // The cause is dropped on purpose: nothing from a request that
          // carried the token travels on.
          throw new Error('GitHub could not be reached to download the update.')
        }
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => {})
        if (response.status < 300 || response.status > 399 || !location)
          throw refused(response.status)
        const target = new URL(location, apiUrl)
        if (target.protocol !== 'https:') throw refused(response.status)
        return publicFetch(target.href, init)
      },
    }
  }

  async getLatestVersion(): Promise<UpdateInfo> {
    let missed: unknown
    const preview = await this.previewLatest().catch((error: unknown) => {
      if (!(error instanceof PreviewFeedUnansweredError)) throw error
      missed = error.reason
      return undefined
    })
    if (preview) return preview
    const latest = await this.publicLatest()
    // The feed this build follows did not answer, so nobody can say that it is up to date.
    // Saying so would also throw away a download that waits to be installed.
    if (missed !== undefined && !gt(latest.version, this.installed.currentVersion.version))
      throw missed
    return latest
  }

  /**
   * The private feed's answer, or undefined when this build has no preview
   * feed, no token came back, the token may not read it, or it has nothing for
   * this computer. Once it has answered, its newest release decides alone: a
   * preview build never "updates" to an older public release.
   */
  private async previewLatest(): Promise<UpdateInfo | undefined> {
    this.#previewToken = undefined
    const feed = this.#preview
    if (!feed) return undefined
    const token = await feed.token().catch(() => undefined)
    if (!token) return undefined
    const rows = await this.previewReleases(feed.repository, token)
    if (!rows) return undefined
    let latest: Release | undefined
    try {
      latest = latestPreviewFor(rows, this.platform, process.arch)
    } catch {
      return undefined
    }
    if (!latest) return undefined
    const current = this.installed.currentVersion.version
    const version = versionFromTag(latest.tag_name)!
    if (!gt(version, current))
      return {
        version: current,
        files: [],
        path: '',
        sha512: '',
        releaseDate: new Date().toISOString(),
      }
    const info = releaseUpdateInfo(latest, this.platform, process.arch, feed.repository)
    const preview: PreviewUpdateInfo = {
      ...info,
      previewAsset: previewAssetUrl(latest, info.asset.name, feed.repository),
    }
    this.#previewToken = token
    return preview
  }

  /** Every release row of the private repository, or undefined for a token that may not read it. */
  private async previewReleases(repository: string, token: string): Promise<unknown[] | undefined> {
    const rows: unknown[] = []
    for (let page = 1; page <= 10; page++) {
      let response: Response
      try {
        response = await this.#previewFetch(
          `https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`,
          {
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${token}`,
              ...apiVersion,
            },
            redirect: 'error',
            signal: AbortSignal.timeout(20_000),
          },
        )
      } catch {
        // The cause stays out: nothing from a request that carried the token travels on.
        throw new PreviewFeedUnansweredError(
          new Error('GitHub could not be reached to check for updates.'),
        )
      }
      if (!response.ok) {
        const retryAt = deferredUntil(response)
        await response.body?.cancel().catch(() => {})
        if (retryAt !== undefined)
          throw new PreviewFeedUnansweredError(new UpdateCheckDeferredError(retryAt))
        if (response.status < 500) return undefined
        throw new PreviewFeedUnansweredError(
          new Error(`GitHub answered the update check with HTTP ${response.status}.`),
        )
      }
      const pageRows: unknown = await response.json().catch(() => undefined)
      if (!Array.isArray(pageRows))
        throw new PreviewFeedUnansweredError(new Error('GitHub returned an invalid release list.'))
      rows.push(...pageRows)
      if (pageRows.length < 100) return rows
    }
    return undefined
  }

  /** The response, or undefined for a 404. */
  private async request(url: string, accept: string): Promise<Response | undefined> {
    let response: Response
    try {
      response = await this.fetch(url, {
        headers: { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(20_000),
      })
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      throw new Error(`GitHub could not be reached to check for updates (${detail}).`, { cause })
    }
    const retryAt = deferredUntil(response)
    if (response.status === 404 || retryAt !== undefined || !response.ok) {
      await response.body?.cancel()
      if (response.status === 404) return undefined
      if (retryAt !== undefined) throw new UpdateCheckDeferredError(retryAt)
      throw new Error(`GitHub answered the update check with HTTP ${response.status}.`)
    }
    return response
  }

  private async publicLatest(): Promise<UpdateInfo> {
    const current = this.installed.currentVersion.version
    // Installs behind one office or VPN address share GitHub's unauthenticated
    // API limit of 60 requests an hour, and a 304 still counts. The release
    // feed is not part of that limit, so a check that finds nothing newer
    // spends none of it, apart from a daily look past a full feed.
    const feed = await this.request(`${releasePage}.atom`, 'application/atom+xml')
    if (!feed) throw new Error(`GitHub could not find the ${PRODUCT_NAME} release feed.`)
    const atom = await feed.text()
    const tags = feedTags(atom)
    const entries = atom.match(/<entry(?:\s|>)/g)?.length ?? 0
    const coversInstalled = tags.some((tag) => {
      const version = versionFromTag(tag)
      return version !== undefined && lte(version, current)
    })
    // Newer bare tags can push every release out of the feed's ten entries,
    // and an entry whose tag cannot be read may be the newer release.
    if (!coversInstalled || tags.length < entries) return this.latestFromReleaseList()
    const newest = newerTags(tags, current)[0]
    if (newest) {
      const row = await this.request(
        `${releaseApi}/tags/${encodeURIComponent(newest)}`,
        'application/vnd.github+json',
      )
      const release = row ? releaseSchema.parse(await row.json()) : undefined
      if (release && !release.draft && release.published_at)
        return releaseUpdateInfo(release, this.platform, process.arch)
      // A pushed tag whose release is still a draft is invisible here, and any
      // number of them may sit above the real release. One list answers all.
      return this.latestFromReleaseList()
    }
    // The feed holds the ten most recently published entries, not the ten highest
    // versions. While it still lists the installed release, everything published
    // after it is in view. Once later-published older versions have pushed it out,
    // a newer release published in between can be hidden too.
    const listsInstalled = tags.some((tag) => {
      const version = versionFromTag(tag)
      return version !== undefined && eq(version, current)
    })
    if (entries >= FEED_ENTRIES) {
      // A higher version published before the installed one can be pushed out
      // even while the installed release is listed. Only the release list shows
      // it, and an hourly read of that would spend the shared API limit.
      const listed = this.releaseList
      if (!listsInstalled || !listed || Date.now() - listed.checkedAt >= RELEASE_LIST_TTL)
        return this.latestFromReleaseList()
      if (gt(listed.latest.version, current)) return listed.latest
    }
    return {
      version: current,
      files: [],
      path: '',
      sha512: '',
      releaseDate: new Date().toISOString(),
    }
  }

  private async latestFromReleaseList(): Promise<UpdateInfo> {
    const releases: unknown[] = []
    // Scan pages rather than trusting GitHub's "Latest" badge or excluding beta
    // releases. Version order decides; publishing an old proof must not hide an update.
    for (let page = 1; page <= 10; page++) {
      const response = await this.request(
        `${releaseApi}?per_page=100&page=${page}`,
        'application/vnd.github+json',
      )
      const rows: unknown = await response?.json()
      if (!Array.isArray(rows)) throw new Error('GitHub returned an invalid release list.')
      releases.push(...rows)
      if (rows.length < 100) {
        const latest = releaseUpdateInfo(selectLatestRelease(releases), this.platform, process.arch)
        this.releaseList = { checkedAt: Date.now(), latest }
        return latest
      }
    }
    throw new Error('GitHub release history exceeded the update lookup limit.')
  }

  resolveFiles(): ResolvedUpdateFileInfo[] {
    throw new Error('GitHub assets must be verified and prepared before installation.')
  }
}
