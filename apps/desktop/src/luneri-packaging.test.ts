import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PRODUCT_OS_NAME } from '@harness/contracts/product'

const manifest = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as {
  productName: string
  dependencies: Record<string, string>
  optionalDependencies?: Record<string, string>
  build: {
    appId: string
    files: string[]
    asarUnpack: string[]
    extraResources: { from: string; to: string }[]
    publish: { provider: string; owner: string; repo: string }[]
  }
}

describe("desktop packaging of the designer's interface", () => {
  it('ships the interface host, the simulator helper and the setup window’s glass', () => {
    expect(manifest.build.files).toContain(
      'dist/{main.js,preload.cjs,host.cjs,native-binding-proof.js}',
    )
    expect(manifest.build.files).toContain('dist/sim-input')
    expect(manifest.build.asarUnpack).toContain('dist/sim-input')
    expect(manifest.build.files).toContain('dist/glass.node')
    expect(manifest.build.asarUnpack).toContain('dist/glass.node')
    expect(manifest.dependencies['node-pty']).toBeDefined()
  })

  it('ships the interface as the only renderer', () => {
    expect(manifest.build.extraResources).toEqual(
      expect.arrayContaining([{ from: '../ui/dist', to: 'ui' }]),
    )
    expect(manifest.build.extraResources).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ to: 'web' })]),
    )
  })

  it('keeps the product identity and update feed', () => {
    expect(manifest.productName).toBe(PRODUCT_OS_NAME)
    expect(manifest.build.appId).toBe('dev.tastecode.desktop')
    expect(manifest.build.publish).toEqual([
      expect.objectContaining({ provider: 'github', owner: 'Leonxlnx', repo: 'tastecode' }),
    ])
    expect(JSON.stringify(manifest)).not.toMatch(/yolren\/mac-glass|"Yolren/)
  })
})
