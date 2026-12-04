import { readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { applyDesktopPath, locateCommandSync } from '@harness/proc'
import { commandOverride } from '@harness/proc/cli'

/** npm's cmd-shim wrapper for the Codex Node launcher, with LF line endings. */
const NPM_CODEX_SHIM = String.raw`@ECHO off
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

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*`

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
  let packageRoot: string
  try {
    const text = readFileSync(shim, 'utf8')
    if (text.replace(/\r\n/g, '\n').trimEnd() !== NPM_CODEX_SHIM) return undefined
    packageRoot = realpathSync(root)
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
  const layout = path.join(vendorRoot(root, `@openai/codex-win32-${arch}`), triple)
  // The variables above are those of the launcher for layout 1. Another layout
  // can need more of them, so its own launcher starts it.
  if (!isKnownLayout(path.join(layout, 'codex-package.json'))) return undefined
  const executable = path.join(layout, 'bin', 'codex.exe')
  if (!isFile(executable)) return undefined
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
function vendorRoot(root: string, platformPackage: string): string {
  try {
    const launcher = createRequire(path.join(root, 'bin', 'codex.js'))
    return path.join(path.dirname(launcher.resolve(`${platformPackage}/package.json`)), 'vendor')
  } catch {
    return path.join(root, 'vendor')
  }
}

function isKnownLayout(file: string): boolean {
  try {
    const layout = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    return layout['layoutVersion'] === 1 && layout['entrypoint'] === 'bin/codex.exe'
  } catch {
    return false
  }
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}
