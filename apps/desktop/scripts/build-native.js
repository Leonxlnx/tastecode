/**
 * Builds the interface's native parts (macOS only) into dist: sim-input, which sends touches and
 * keys to an iOS simulator (native/sim-input.m), and glass.node, the setup window's Liquid Glass
 * and what macOS lets the app's notifications do (native/glass.m). Skipped with a note where there
 * is no clang; the app goes on without them.
 * Windows and Linux never compile anything here.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const outdir = path.join(root, 'dist')

/** Both kinds of Mac, back to macOS 12. */
const COMMON = ['-fobjc-arc', '-O2', '-Wall', '-arch', 'arm64', '-arch', 'x86_64']

const PARTS = [
  {
    source: 'sim-input.m',
    out: 'sim-input',
    flags: ['-mmacosx-version-min=12.0', '-framework', 'Foundation'],
    without: 'the simulator will be view only',
  },
  {
    source: 'glass.m',
    out: 'glass.node',
    flags: [
      '-mmacosx-version-min=12.0',
      // An addon: Electron has Node's own symbols, and the headers come with this Node.
      '-bundle',
      '-undefined',
      'dynamic_lookup',
      '-I',
      path.join(path.dirname(process.execPath), '..', 'include', 'node'),
      '-framework',
      'Cocoa',
      '-framework',
      'QuartzCore',
      '-framework',
      'UserNotifications',
    ],
    without: 'the first start stands in the main window',
  },
]

export function buildNative() {
  if (process.platform !== 'darwin') return
  mkdirSync(outdir, { recursive: true })
  for (const part of PARTS) {
    const source = path.join(root, 'native', part.source)
    const out = path.join(outdir, part.out)
    // Up to date already (a dev restart): nothing to do.
    if (existsSync(out) && statSync(out).mtimeMs >= statSync(source).mtimeMs) continue
    try {
      execFileSync('xcrun', ['clang', ...COMMON, ...part.flags, source, '-o', out], {
        stdio: ['ignore', 'inherit', 'inherit'],
      })
    } catch {
      console.warn(`${part.out} was not built (no clang?): ${part.without}.`)
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  buildNative()
