import { execFile, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export type DesktopPathOptions = {
  platform?: NodeJS.Platform
  home?: string
  env?: NodeJS.ProcessEnv
}

/**
 * PATH a GUI-launched desktop process can actually use.
 *
 * Finder, Explorer and Electron do not load a login shell, so user CLI shims
 * in `~/.local/bin`, Homebrew and npm global bins are missing even when the
 * same machine's terminal has them. Provider detection, `spawnCli` and the
 * PTY all read this PATH.
 */
export function desktopPath(
  current: string | undefined = undefined,
  options: DesktopPathOptions = {},
): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  // A copied Windows environment is case-sensitive JavaScript even though the OS is not.
  current ??=
    platform === 'win32'
      ? (Object.entries(env).findLast(([key]) => key.toLowerCase() === 'path')?.[1] ?? '')
      : (env.PATH ?? '')
  const home = options.home ?? homedir(platform, env)
  const { join, delimiter } = platform === 'win32' ? path.win32 : path.posix
  const inherited = current.split(delimiter).filter((entry): entry is string => Boolean(entry))
  const extras = extraDirectories(platform, home, env, join).filter((entry): entry is string =>
    Boolean(entry),
  )
  // An app opened from the macOS Dock or a bare launcher inherits only OS system folders
  // (/usr/bin:/bin:/usr/sbin:/sbin). Put user, version-manager and Homebrew folders ahead of
  // those bare defaults so Homebrew python3/ruby and user tools match the user's terminal,
  // while preserving inherited precedence whenever PATH already carries user or custom entries.
  // What only the login shell knows comes after the folders found here, so no program changes
  // for another one while the app runs.
  const own = platform === 'win32' ? [] : loginPath
  const ordered =
    platform === 'darwin' && isBarePosixSystemPath(inherited)
      ? [...extras, ...own, ...inherited]
      : [...inherited, ...extras, ...own]
  const seen = new Set<string>()
  const entries = ordered.filter((entry) => {
    const key = platform === 'win32' ? entry.toLowerCase() : entry
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return entries.join(delimiter)
}

/** Put the desktop-safe PATH on an environment object, defaulting to this process. */
export function applyDesktopPath(env: NodeJS.ProcessEnv = process.env): string {
  const next = desktopPath(undefined, { env })
  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key]
  }
  env.PATH = next
  return next
}

export type TerminalLocaleOptions = {
  platform?: NodeJS.Platform
  /** The language and region set on this Mac, as macOS writes it (`de_DE`, `zh-Hans_CN`). */
  system?: () => string
  /** Whether the system has a locale of this name. */
  known?: (name: string) => boolean
}

let macLocale: string | undefined
function readMacLocale(): string {
  macLocale ??=
    spawnSync('/usr/bin/defaults', ['read', '-g', 'AppleLocale'], {
      encoding: 'utf8',
      timeout: 1_000,
    }).stdout ?? ''
  return macLocale
}

/**
 * Gives a Mac's terminal a UTF-8 locale. An app started from the Dock or Finder has none, and
 * a shell without one runs in the plain C locale: umlauts and emoji show as byte codes.
 * Terminal.app sets one for its shells too. Whatever the environment already says stays.
 */
export function applyTerminalLocale(
  env: NodeJS.ProcessEnv,
  options: TerminalLocaleOptions = {},
): void {
  if ((options.platform ?? process.platform) !== 'darwin') return
  if (env['LC_ALL'] || env['LC_CTYPE'] || env['LANG']) return
  const known = options.known ?? ((name) => existsSync(path.posix.join('/usr/share/locale', name)))
  const [, language, region] =
    /^([a-z]{2,3})(?:[-_][A-Z][a-z]{3})?[-_]([A-Z]{2})\b/.exec(
      (options.system ?? readMacLocale)(),
    ) ?? []
  // A language and region that do not go together (English in Germany) have no locale.
  const own = `${language}_${region}.UTF-8`
  env['LANG'] = language && region && known(own) ? own : 'en_US.UTF-8'
}

let loginPath: string[] = []

/** What the login shell puts on PATH (login-path.ts). Says whether a folder is new here. */
export function noteLoginPath(entries: readonly string[]): boolean {
  const known = new Set(desktopPath().split(path.posix.delimiter))
  loginPath = [...entries]
  return entries.some((entry) => !known.has(entry))
}

/** Exports one registry key to a .reg file, the way `reg.exe export` does. */
export type RegistryExport = (key: string, file: string) => Promise<void>

const ENVIRONMENT_KEYS = [
  // Windows builds a new process's PATH as the machine PATH, then the user's.
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
  'HKCU\\Environment',
]
const REGISTRY_PATH_TTL_MS = 10_000
const REGISTRY_EXPORT_TIMEOUT_MS = 2_000

let registryPath: string[] = []
let registryRead: { at: number; done: Promise<void> } | undefined

const exportRegistryKey: RegistryExport = (key, file) =>
  new Promise((resolve, reject) => {
    // The full path: a reg.exe earlier on PATH must not answer instead.
    const reg = path.win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe')
    execFile(
      reg,
      ['export', key, file, '/y'],
      { windowsHide: true, timeout: REGISTRY_EXPORT_TIMEOUT_MS },
      (error) => (error ? reject(error) : resolve()),
    )
  })

/**
 * Re-read the PATH Windows would give a process started now.
 *
 * The desktop's PATH is fixed when it launches, and an installer that runs
 * later (agy, Grok, Cursor, winget) adds its folder to the PATH in the
 * registry, so a fresh install stayed invisible until a restart. desktopPath()
 * appends what this finds after the inherited PATH. `reg.exe export` writes
 * UTF-16, which keeps non-ASCII folder names that `reg query` would garble.
 * Runs at most every 10 s, never throws, and keeps the last answer on failure.
 */
export function refreshWindowsPath(
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; run?: RegistryExport } = {},
): Promise<void> {
  if ((options.platform ?? process.platform) !== 'win32') return Promise.resolve()
  if (registryRead && Date.now() - registryRead.at < REGISTRY_PATH_TTL_MS) return registryRead.done
  const done = readRegistryPath(options.run ?? exportRegistryKey, options.env ?? process.env).then(
    (entries) => {
      if (entries) registryPath = entries
    },
    () => undefined,
  )
  registryRead = { at: Date.now(), done }
  return done
}

/** Make the next refreshWindowsPath() read the registry again. */
export function expireWindowsPath(): void {
  registryRead = undefined
}

/** Forget what the registry said; tests only. */
export function resetWindowsPathForTests(): void {
  registryRead = undefined
  registryPath = []
}

async function readRegistryPath(
  run: RegistryExport,
  env: NodeJS.ProcessEnv,
): Promise<string[] | undefined> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'tastecode-path-'))
  try {
    const values = await Promise.all(
      ENVIRONMENT_KEYS.map(async (key, index) => {
        const file = path.join(folder, `${index}.reg`)
        try {
          await run(key, file)
          return parseRegistryPath(await readFile(file))
        } catch {
          return undefined
        }
      }),
    )
    if (values.every((value) => value === undefined)) return undefined
    return values
      .flatMap((value) => (value ?? '').split(';'))
      .map((entry) => expandVariables(entry.trim().replace(/^"|"$/g, ''), env))
      .filter((entry) => entry !== '' && !entry.includes('%'))
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** The `Path` value of one exported Environment key, as text. */
export function parseRegistryPath(content: Buffer): string | undefined {
  const utf16 = content[0] === 0xff && content[1] === 0xfe
  const text = content.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '')
  // A long hex value wraps: a line ends in `,\` and the next one is indented.
  const lines = text.replace(/,\\\r?\n\s*/g, ',').split(/\r?\n/)
  const line = lines.find((entry) => /^"path"=/i.test(entry))
  if (!line) return undefined
  const value = line.slice(line.indexOf('=') + 1)
  // REG_SZ: a quoted string with `\\` and `\"` escapes.
  if (value.startsWith('"')) return value.slice(1, -1).replace(/\\(["\\])/g, '$1')
  // REG_EXPAND_SZ: hex(2) bytes of NUL-terminated UTF-16LE.
  const hex = /^hex\(2\):([0-9a-f,]*)$/i.exec(value)?.[1]
  if (hex === undefined) return undefined
  const bytes = hex
    .split(',')
    .filter(Boolean)
    .map((byte) => Number.parseInt(byte, 16))
  return Buffer.from(bytes).toString('utf16le').replace(/\0+$/, '')
}

function expandVariables(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/%([^%;]+)%/g, (whole, name: string) => {
    const match = Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())
    return match?.[1] ?? whole
  })
}

function homedir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === 'win32') return env.USERPROFILE ?? env.HOME ?? os.homedir()
  return env.HOME ?? os.homedir()
}

const BARE_POSIX_SYSTEM_DIRS = new Set([
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  '/Library/Apple/usr/bin',
])

function isBarePosixSystemPath(entries: readonly string[]): boolean {
  return entries.every((entry) => {
    const normalized = entry.length > 1 ? entry.replace(/\/+$/, '') : entry
    return BARE_POSIX_SYSTEM_DIRS.has(normalized)
  })
}

function absoluteFor(value: string | undefined, platform: NodeJS.Platform): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const style = platform === 'win32' ? path.win32 : path.posix
  return style.isAbsolute(trimmed) ? trimmed : undefined
}

function envCaseInsensitive(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  name: string,
): string | undefined {
  if (platform !== 'win32') return env[name]
  const target = name.toLowerCase()
  return Object.entries(env).findLast(([key]) => key.toLowerCase() === target)?.[1]
}

function parseSemver(name: string): readonly [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(name)
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compareSemverDesc(a: string, b: string): number {
  const va = parseSemver(a)
  const vb = parseSemver(b)
  if (!va || !vb) return b.localeCompare(a)
  return vb[0] - va[0] || vb[1] - va[1] || vb[2] - va[2] || b.localeCompare(a)
}

function sortedVersionDirs(parentDir: string): string[] {
  try {
    return readdirSync(parentDir)
      .filter((entry) => parseSemver(entry) !== undefined)
      .sort(compareSemverDesc)
  } catch {
    return []
  }
}

/** Resolve an nvm alias (e.g. `default` -> `lts/*` -> `lts/jod` -> `v22.14.0`) safely. */
function resolveNvmAlias(
  root: string,
  alias: string,
  versions: readonly string[],
  join: (...parts: string[]) => string,
): string | undefined {
  let target = alias.trim()
  const visited = new Set<string>()
  for (let depth = 0; depth < 8 && target; depth++) {
    if (visited.has(target)) break
    visited.add(target)
    if (target === 'node' || target === 'stable') return versions[0]
    if (target === 'system') return undefined
    const candidateFile = target.startsWith('lts/')
      ? join(root, 'alias', ...target.split('/'))
      : join(root, 'alias', target)
    try {
      const next = readFileSync(candidateFile, 'utf8').trim()
      if (next) {
        target = next
        continue
      }
    } catch {
      // Not an alias file; treat as a version prefix below.
    }
    break
  }
  if (!target) return undefined
  const prefix = /^\d+(?:\.\d+)*$/.test(target) ? `v${target}` : target
  return versions.find((version) => version === prefix || version.startsWith(`${prefix}.`))
}

function nvmBinDirectories(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
  xdgConfig: string,
  join: (...parts: string[]) => string,
): Array<string | undefined> {
  if (platform === 'win32') {
    return [
      absoluteFor(envCaseInsensitive(env, platform, 'NVM_SYMLINK'), platform),
      absoluteFor(envCaseInsensitive(env, platform, 'NVM_HOME'), platform),
    ]
  }
  const roots = [
    ...new Set(
      [absoluteFor(env.NVM_DIR, platform), join(home, '.nvm'), join(xdgConfig, 'nvm')].filter(
        (entry): entry is string => Boolean(entry),
      ),
    ),
  ]
  const dirs: string[] = []
  for (const root of roots) {
    const versionsDir = join(root, 'versions', 'node')
    const versions = sortedVersionDirs(versionsDir)
    if (versions.length > 0) {
      const resolvedDefault = resolveNvmAlias(root, 'default', versions, join)
      if (resolvedDefault) dirs.push(join(versionsDir, resolvedDefault, 'bin'))
      const currentBin = join(root, 'current', 'bin')
      if (existsSync(currentBin)) dirs.push(currentBin)
      for (const version of versions) {
        if (version !== resolvedDefault) dirs.push(join(versionsDir, version, 'bin'))
      }
    } else {
      const currentBin = join(root, 'current', 'bin')
      if (existsSync(currentBin)) dirs.push(currentBin)
    }
  }
  return dirs
}

function fnmBinDirectories(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
  xdgData: string,
  join: (...parts: string[]) => string,
): Array<string | undefined> {
  const roots =
    platform === 'win32'
      ? [
          absoluteFor(envCaseInsensitive(env, platform, 'FNM_DIR'), platform),
          env.APPDATA ? join(env.APPDATA, 'fnm') : undefined,
          join(home, '.fnm'),
        ]
      : [
          absoluteFor(env.FNM_DIR, platform),
          platform === 'darwin' ? join(home, 'Library', 'Application Support', 'fnm') : undefined,
          join(xdgData, 'fnm'),
          join(home, '.fnm'),
        ]
  const uniqueRoots = [...new Set(roots.filter((entry): entry is string => Boolean(entry)))]
  const dirs: string[] = []
  for (const root of uniqueRoots) {
    dirs.push(
      platform === 'win32'
        ? join(root, 'aliases', 'default')
        : join(root, 'aliases', 'default', 'bin'),
    )
    const versionsDir = join(root, 'node-versions')
    for (const version of sortedVersionDirs(versionsDir)) {
      dirs.push(
        platform === 'win32'
          ? join(versionsDir, version, 'installation')
          : join(versionsDir, version, 'installation', 'bin'),
      )
    }
  }
  return dirs
}

/** Parse `prefix=...` from a user's `.npmrc` without invoking a shell. */
function readNpmrcPrefix(
  home: string,
  platform: NodeJS.Platform,
  join: (...parts: string[]) => string,
): string | undefined {
  let text: string
  try {
    text = readFileSync(join(home, '.npmrc'), 'utf8')
  } catch {
    return undefined
  }
  let found: string | undefined
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const match = /^prefix\s*=\s*(.+)$/.exec(line)
    if (!match) continue
    let value = match[1]!.trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1).trim()
    }
    if (value === '~') value = home
    else if (value.startsWith('~/') || value.startsWith('~\\')) value = join(home, value.slice(2))
    else if (value.startsWith('${HOME}/') || value.startsWith('${HOME}\\')) {
      value = join(home, value.slice('${HOME}/'.length))
    }
    const resolved = absoluteFor(value, platform)
    if (resolved) found = resolved
  }
  return found
}

function npmPrefixDirectories(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
  join: (...parts: string[]) => string,
): Array<string | undefined> {
  const envPrefix =
    absoluteFor(envCaseInsensitive(env, platform, 'NPM_CONFIG_PREFIX'), platform) ??
    absoluteFor(env.npm_config_prefix, platform)
  const rcPrefix = readNpmrcPrefix(home, platform, join)
  const prefixes = [envPrefix, rcPrefix, join(home, '.npm-global')].filter(
    (entry): entry is string => Boolean(entry),
  )
  return prefixes.map((prefix) => (platform === 'win32' ? prefix : join(prefix, 'bin')))
}

function extraDirectories(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
  join: (...parts: string[]) => string,
): Array<string | undefined> {
  const xdgData =
    platform === 'win32'
      ? join(home, '.local', 'share')
      : (absoluteFor(env.XDG_DATA_HOME, platform) ?? join(home, '.local', 'share'))
  const xdgConfig =
    platform === 'win32'
      ? join(home, '.config')
      : (absoluteFor(env.XDG_CONFIG_HOME, platform) ?? join(home, '.config'))
  const pnpmHome = absoluteFor(envCaseInsensitive(env, platform, 'PNPM_HOME'), platform)
  const miseData = absoluteFor(envCaseInsensitive(env, platform, 'MISE_DATA_DIR'), platform)
  const userBins = [
    join(home, '.local', 'bin'),
    join(home, '.claude', 'local'),
    join(home, 'bin'),
    join(home, '.cargo', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.deno', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.asdf', 'shims'),
    miseData ? join(miseData, 'shims') : undefined,
    join(xdgData, 'mise', 'shims'),
    // Grok's official installer, whose PATH change a running shell never sees.
    join(home, '.grok', 'bin'),
    // OpenCode's, the same.
    join(home, '.opencode', 'bin'),
  ]
  if (platform === 'win32') {
    return [
      // The PATH Windows would give a process started now, read from the
      // registry: installers add their folder there, after the app started.
      ...registryPath,
      ...npmPrefixDirectories(platform, home, env, join),
      env.APPDATA ? join(env.APPDATA, 'npm') : undefined,
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps') : undefined,
      pnpmHome,
      pnpmHome ? join(pnpmHome, 'bin') : undefined,
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'pnpm') : undefined,
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Volta', 'bin') : undefined,
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'mise', 'shims') : undefined,
      ...nvmBinDirectories(platform, home, env, xdgConfig, join),
      ...fnmBinDirectories(platform, home, env, xdgData, join),
      // Cursor's installer, whose PATH change a running shell never sees.
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'cursor-agent') : undefined,
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin') : undefined,
      // Antigravity's installer, whose PATH change a running shell never sees.
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'agy', 'bin') : undefined,
      // winget's links for command-line packages such as Claude Code.
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links') : undefined,
      ...userBins,
      join(home, 'scoop', 'shims'),
      env.ProgramData ? join(env.ProgramData, 'chocolatey', 'bin') : undefined,
    ]
  }
  return [
    ...userBins,
    ...(pnpmHome ? [join(pnpmHome, 'bin'), pnpmHome] : []),
    ...(platform === 'darwin'
      ? [join(home, 'Library', 'pnpm', 'bin'), join(home, 'Library', 'pnpm')]
      : [join(xdgData, 'pnpm', 'bin'), join(xdgData, 'pnpm')]),
    ...npmPrefixDirectories(platform, home, env, join),
    ...nvmBinDirectories(platform, home, env, xdgConfig, join),
    ...fnmBinDirectories(platform, home, env, xdgData, join),
    ...(platform === 'darwin'
      ? ['/opt/homebrew/bin', '/opt/homebrew/sbin']
      : ['/opt/homebrew/bin']),
    '/usr/local/bin',
  ]
}
