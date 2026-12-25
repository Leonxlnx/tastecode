/// <reference types="node" />
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * Replies are laid out in Swift (`DocumentLayout.swift`), so this compiles the
 * UI module's plain UIKit files for Mac Catalyst with a small driver and runs
 * the real layout on macOS. Other systems skip it.
 */
const moduleDirectory = fileURLToPath(new URL('../../modules/tastecode-ui/ios/', import.meta.url))

function hasCatalyst(): boolean {
  if (process.platform !== 'darwin') return false
  return spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0
}

/** Prints the laid-out height of numbered lists of 8 to 12 items, one per line. */
const driver = `
import UIKit

let style = TranscriptStyle(traits: UITraitCollection(preferredContentSizeCategory: .large))
for count in 8...12 {
  let reply = (1...count).map { "\\($0). Fact number \\($0)." }.joined(separator: "\\n")
  let layout = DocumentBuilder.layout(reply, width: 362, style: style, images: ImageSizes(), scale: 3)
  print(layout.height)
}
`

describe.skipIf(!hasCatalyst())('reply layout in Swift', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'document-layout-swift-'))
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  it('gives every item of a numbered list past 9 its own height', () => {
    // The Expo glue needs the whole app; the layout does not.
    const sources = readdirSync(moduleDirectory)
      .filter((name) => name.endsWith('.swift'))
      .map((name) => path.join(moduleDirectory, name))
      .filter((file) => !/^import (ExpoModulesCore|React)/m.test(readFileSync(file, 'utf8')))
    const main = path.join(directory, 'main.swift')
    const binary = path.join(directory, 'layout')
    writeFileSync(main, driver)
    const sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path']).toString().trim()
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
    execFileSync(
      'xcrun',
      [
        '--sdk',
        'macosx',
        'swiftc',
        '-target',
        `${arch}-apple-ios26.0-macabi`,
        '-Fsystem',
        path.join(sdk, 'System/iOSSupport/System/Library/Frameworks'),
        '-enable-bare-slash-regex',
        // The pod's files lean on UIKit imported once for the whole module.
        '-Xfrontend',
        '-import-module',
        '-Xfrontend',
        'UIKit',
        ...sources,
        main,
        '-o',
        binary,
      ],
      { stdio: 'pipe' },
    )
    const heights = execFileSync(binary).toString().trim().split('\n').map(Number)
    expect(heights).toHaveLength(5)
    for (let index = 1; index < heights.length; index++) {
      expect(heights[index], `${index + 8} items`).toBeGreaterThan(heights[index - 1]!)
    }
  }, 300_000)
})
