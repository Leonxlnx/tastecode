import { readFileSync } from 'node:fs'

const launcher = JSON.parse(
  readFileSync(new URL('./fixtures/codex-launcher-0.166.0.json', import.meta.url), 'utf8'),
) as { lines: string[] }
export const STOCK_CODEX_LAUNCHER = launcher.lines.join('\n')

/** npm 10/11 cmd-shim output for @openai/codex, whose bin is a Node launcher. */
export const NPM_CODEX_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  '',
].join('\r\n')

/**
 * A vendor folder as Codex 0.166 publishes it under `prefix`, relative to the
 * npm folder: the platform package's manifest (none when the binaries ship in
 * @openai/codex itself), the layout description and the executable.
 */
export function codexVendorFiles(
  prefix: string,
  layout: object = { layoutVersion: 1, entrypoint: 'bin/codex.exe' },
  executable = true,
) {
  const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
  const vendor = `${prefix}/vendor/${triple}`
  return {
    ...(prefix === 'node_modules/@openai/codex'
      ? {}
      : { [`${prefix}/package.json`]: '{"name":"@openai/codex"}' }),
    [`${vendor}/codex-package.json`]: JSON.stringify(layout),
    ...(executable ? { [`${vendor}/bin/codex.exe`]: 'MZ' } : {}),
  }
}
