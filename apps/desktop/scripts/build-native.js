/**
 * Builds the interface's native helpers (macOS only) into dist: sim-input, which sends touches
 * and keys to an iOS simulator (native/sim-input.m), and computer-helper, which reads the
 * screen and sends input for computer use (native/computer-helper.m). Skipped with a note
 * where there is no clang; the simulator then stays view only and computer use is unavailable.
 * Windows and Linux never compile anything here.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const outdir = path.join(root, 'dist')

const HELPERS = [
  {
    name: 'sim-input',
    sources: ['sim-input.m'],
    // Back to macOS 12.
    minimum: '12.0',
    flags: ['-fobjc-arc'],
    frameworks: ['Foundation'],
    missing: 'the simulator will be view only',
  },
  {
    name: 'computer-helper',
    sources: ['computer-helper.m', 'computer-input.m', 'computer-helper.h'],
    // ScreenCaptureKit's screenshot call came with macOS 14; the server offers computer use
    // from there on only.
    minimum: '14.0',
    // The helper reports failures as Objective-C exceptions; release what they unwind.
    flags: ['-fobjc-arc', '-fobjc-arc-exceptions'],
    frameworks: [
      'Foundation',
      'AppKit',
      'ApplicationServices',
      'Carbon',
      'CoreText',
      'ImageIO',
      'ScreenCaptureKit',
    ],
    missing: 'computer use will be unavailable on this Mac',
  },
]

export function buildNative() {
  if (process.platform !== 'darwin') return
  mkdirSync(outdir, { recursive: true })
  for (const helper of HELPERS) {
    const sources = helper.sources.map((name) => path.join(root, 'native', name))
    const out = path.join(outdir, helper.name)
    // Up to date already (a dev restart): nothing to do.
    if (
      existsSync(out) &&
      sources.every((source) => statSync(out).mtimeMs >= statSync(source).mtimeMs)
    )
      continue
    try {
      execFileSync(
        'xcrun',
        [
          'clang',
          ...helper.flags,
          '-O2',
          '-Wall',
          // Both kinds of Mac.
          '-arch',
          'arm64',
          '-arch',
          'x86_64',
          `-mmacosx-version-min=${helper.minimum}`,
          ...helper.frameworks.flatMap((framework) => ['-framework', framework]),
          ...sources.filter((source) => source.endsWith('.m')),
          '-o',
          out,
        ],
        { stdio: ['ignore', 'inherit', 'inherit'] },
      )
    } catch {
      console.warn(`${helper.name} was not built (no clang?): ${helper.missing}.`)
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  buildNative()
