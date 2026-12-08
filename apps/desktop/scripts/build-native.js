/**
 * Builds the interface's native helper (macOS only) into dist: sim-input, which sends touches
 * and keys to an iOS simulator (native/sim-input.m). Skipped with a note where there is no
 * clang; the simulator then stays view only. Windows and Linux never compile anything here.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const outdir = path.join(root, 'dist')

export function buildNative() {
  if (process.platform !== 'darwin') return
  const source = path.join(root, 'native', 'sim-input.m')
  const out = path.join(outdir, 'sim-input')
  // Up to date already (a dev restart): nothing to do.
  if (existsSync(out) && statSync(out).mtimeMs >= statSync(source).mtimeMs) return
  mkdirSync(outdir, { recursive: true })
  try {
    execFileSync(
      'xcrun',
      [
        'clang',
        '-fobjc-arc',
        '-O2',
        '-Wall',
        // Both kinds of Mac, back to macOS 12.
        '-arch',
        'arm64',
        '-arch',
        'x86_64',
        '-mmacosx-version-min=12.0',
        '-framework',
        'Foundation',
        source,
        '-o',
        out,
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    )
  } catch {
    console.warn('sim-input was not built (no clang?): the simulator will be view only.')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  buildNative()
