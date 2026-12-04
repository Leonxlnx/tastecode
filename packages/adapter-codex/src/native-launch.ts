import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { applyDesktopPath, locateCommandSync } from '@harness/proc'
import { cachedLauncherProbe, commandOverride } from '@harness/proc/cli'

/** npm's batch wrapper for the Codex Node launcher, including the final CRLF. */
const NPM_CODEX_SHIM = Buffer.from(
  String.raw`@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
`.replaceAll('\n', '\r\n'),
)

const stockShim = cachedLauncherProbe(1024, (bytes) => bytes.equals(NPM_CODEX_SHIM))
// Exact bytes of @openai/codex 0.166.0 bin/codex.js. Recheck its layout and
// environment handling before recognizing another release's launcher.
const stockLauncher = cachedLauncherProbe(
  12 * 1024,
  (bytes) =>
    createHash('sha256').update(bytes).digest('hex') ===
    'e14fc83739c13c1074b12bd1acce4010c893c7f6fbfc1593b4a31d74cabb57af',
)
const knownLayout = cachedLauncherProbe(4096, (bytes) => {
  const layout = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
  return layout['layoutVersion'] === 1 && layout['entrypoint'] === 'bin/codex.exe'
})
const plainPlatformPackage = cachedLauncherProbe(4096, (bytes) => {
  const manifest: unknown = JSON.parse(bytes.toString('utf8'))
  return (
    manifest !== null &&
    typeof manifest === 'object' &&
    !Array.isArray(manifest) &&
    !('exports' in manifest)
  )
})

/** What to start in place of `codex`, and the environment its launcher would give it. */
export type CodexLaunch = { executable: string; env: NodeJS.ProcessEnv }

/**
 * The native executable behind an npm install of Codex on Windows.
 *
 * `codex` is looked up once, in the same PATH order spawnCli and a terminal
 * use. Only npm's unmodified shim for the @openai/codex Node launcher maps to
 * the vendor `codex.exe`, with the variables that launcher sets. Anything else
 * (a standalone executable, which spawnCli starts directly anyway, an edited
 * shim, another package manager, a vendor layout other than the one this
 * mirrors, a missing binary) gives undefined and the caller starts `codex`
 * as before. Synchronous, so disposal cannot race a pending spawn.
 */
export function codexNpmLaunch(environment: NodeJS.ProcessEnv = {}): CodexLaunch | undefined {
  if (process.platform !== 'win32' || commandOverride('codex')) return undefined
  const arch = process.arch
  if (arch !== 'x64' && arch !== 'arm64') return undefined
  // spawnCli's environment for a call without replaceEnv.
  const env = { ...process.env, ...environment }
  applyDesktopPath(env)
  const shim = locateCommandSync('codex', env)
  if (!shim || !/\.cmd$/i.test(shim)) return undefined
  const modules = path.join(path.dirname(shim), 'node_modules')
  const root = path.join(modules, '@openai', 'codex')
  if (!stockShim(shim)) return undefined
  const launcher = path.join(root, 'bin', 'codex.js')
  let packageRoot: string
  try {
    packageRoot = realpathSync(root)
    if (realpathSync(launcher).toLowerCase() !== launcher.toLowerCase()) return undefined
  } catch {
    return undefined
  }
  // Linked packages and other managers have their own update environment.
  // Leave their launcher in charge of choosing it.
  if (
    packageRoot.toLowerCase() !== root.toLowerCase() ||
    /(?:^|[\\/])(?:\.bun|\.pnpm|packages)(?:[\\/]|$)/i.test(root) ||
    /\bbun\//.test(env['npm_config_user_agent'] ?? '') ||
    env['npm_execpath']?.includes('bun') ||
    isFile(path.join(modules, '.modules.yaml'))
  )
    return undefined
  const triple = arch === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc'
  const vendor = vendorRoot(launcher, root, `@openai/codex-win32-${arch}`)
  if (!vendor) return undefined
  const layout = path.join(vendor, triple)
  // The variables above are those of the launcher for layout 1. Another layout
  // can need more of them, so its own launcher starts it.
  if (!knownLayout(path.join(layout, 'codex-package.json'))) return undefined
  const executable = path.join(layout, 'bin', 'codex.exe')
  if (!stockLauncher(launcher, executable)) return undefined
  for (const key of Object.keys(env)) {
    if (/^CODEX_MANAGED_(?:BY_(?:NPM|BUN|PNPM|VITE_PLUS)|PACKAGE_ROOT)$/i.test(key)) delete env[key]
  }
  env['CODEX_MANAGED_BY_NPM'] = '1'
  env['CODEX_MANAGED_PACKAGE_ROOT'] = packageRoot
  return { executable, env }
}

/**
 * Where `bin/codex.js` takes its binaries from: the platform package Node
 * resolves from the launcher itself, else the package's own vendor folder.
 */
function vendorRoot(launcher: string, root: string, platformPackage: string): string | undefined {
  try {
    // Node caches require.resolve results for the life of this server. Walk its
    // search paths afresh, deferring exports maps and links to the real launcher.
    const folders = createRequire(launcher).resolve.paths(platformPackage)
    if (!folders) return undefined
    for (const folder of folders) {
      const candidate = path.join(folder, platformPackage)
      if (!statSync(candidate, { throwIfNoEntry: false })) continue
      const manifest = path.join(candidate, 'package.json')
      if (
        !plainPlatformPackage(manifest) ||
        realpathSync(manifest).toLowerCase() !== manifest.toLowerCase()
      )
        return undefined
      return path.join(candidate, 'vendor')
    }
    return path.join(root, 'vendor')
  } catch {
    return undefined
  }
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}
