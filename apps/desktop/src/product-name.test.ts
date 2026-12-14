import { readFileSync } from 'node:fs'
import { PRODUCT_NAME, PRODUCT_OS_NAME } from '@harness/contracts/product'
import { describe, expect, it } from 'vitest'
import { UPDATE_WINDOW_APP_NAME, updateWindowTitle } from './update-window.js'

const json = (relative: string) =>
  JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as Record<string, unknown>

const product = json('../../../product.json') as { name: string; osName: string }
const manifest = json('../package.json') as {
  productName: string
  build: {
    win: { executableName?: string }
    mac: { extendInfo: { NSMicrophoneUsageDescription: string } }
  }
}

describe("the desktop app's name", () => {
  it('comes from product.json, through the contracts mirror', () => {
    expect(PRODUCT_NAME).toBe(product.name)
    expect(PRODUCT_OS_NAME).toBe(product.osName)
  })

  it('names the installer, the exe and the macOS bundle as the operating system shows it', () => {
    expect(manifest.productName).toBe(PRODUCT_OS_NAME)
    expect(manifest.build.mac.extendInfo.NSMicrophoneUsageDescription).toMatch(
      new RegExp(`^${PRODUCT_NAME} uses your microphone `),
    )
  })

  it('keeps the Windows exe file name of installed copies, whatever the name', () => {
    // electron-builder names the exe and a fresh install's folder after executableName. An
    // update only keeps desktop and Start menu shortcuts (renamed to the new name) and taskbar
    // pins when the exe it installs already exists at the old path (installUtil.nsh), so this
    // stays "Taste Code" and does not follow product.json.
    expect(manifest.build.win.executableName).toBe('Taste Code')
  })

  it('titles the update window with the name text uses', () => {
    expect(UPDATE_WINDOW_APP_NAME).toBe(PRODUCT_NAME)
    expect(updateWindowTitle('1.2.3')).toBe(`Updating ${PRODUCT_NAME} (1.2.3)`)
  })
})
