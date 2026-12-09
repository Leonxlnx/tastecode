import { readFileSync } from 'node:fs'
import { PRODUCT_NAME, PRODUCT_OS_NAME } from '@harness/contracts/product'
import { describe, expect, it } from 'vitest'
import { UPDATE_WINDOW_APP_NAME, updateWindowTitle } from './update-window.js'

const json = (relative: string) =>
  JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as Record<string, unknown>

const product = json('../../../product.json') as { name: string; osName: string }
const manifest = json('../package.json') as {
  productName: string
  build: { mac: { extendInfo: { NSMicrophoneUsageDescription: string } } }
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

  it('titles the update window with the name text uses', () => {
    expect(UPDATE_WINDOW_APP_NAME).toBe(PRODUCT_NAME)
    expect(updateWindowTitle('1.2.3')).toBe(`Updating ${PRODUCT_NAME} (1.2.3)`)
  })
})
