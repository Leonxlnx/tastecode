import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { writeDesignArtifact, writeDesignKitFile } from './artifact-store.js'
import { relativizeAssetPaths } from './assets.js'
import { acquireBrandFonts, localBrandFonts } from './brand-fonts.js'

vi.mock('node:fs', { spy: true })

const share =
  process.platform === 'win32'
    ? '\\\\no-such-host.invalid\\share'
    : '/net/no-such-host.invalid/share'

let root = ''
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'design-network-links-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Everything these ask follows a link. */
const followed = () =>
  [existsSync, mkdirSync, realpathSync].flatMap((one) =>
    vi.mocked(one as typeof existsSync).mock.calls.map(([file]) => String(file)),
  )

describe('a place on another computer', () => {
  it('that a model names for a file is left as it is, and not looked up', () => {
    const destination = path.join(share, 'hero.png')
    vi.clearAllMocks()
    const manifest = {
      assets: [{ destination, source: { kind: 'project', reference: destination } }],
    }
    expect(relativizeAssetPaths(manifest, root)).toEqual(manifest)
    expect(followed().filter((file) => file.includes('no-such-host'))).toEqual([])
  })

  it.skipIf(!canCreateSymlinks())(
    'that a folder of the project links to is refused, and not looked up',
    async () => {
      const taste = path.join(realpathSync(root), '.taste')
      symlinkSync(share, taste, 'dir')
      symlinkSync(share, path.join(root, 'assets'), 'dir')
      vi.clearAllMocks()
      expect(() => writeDesignArtifact(root, 'brief.json', {})).toThrow('real directory')
      expect(() => writeDesignKitFile(root, 'kit.html', '')).toThrow('real directory')

      const brand = {
        typefaces: [{ family: 'Syne', source: 'Google Fonts', roles: ['all'], weights: [400] }],
      }
      expect(localBrandFonts(brand, root)).toMatchObject([{ status: 'failed' }])
      const face =
        '/* latin */ @font-face { src: url(https://fonts.gstatic.com/a.woff2) format("woff2"); }'
      const fetched = async (url: string) =>
        new Response(url.includes('css2') ? face : url.endsWith('.woff2') ? 'wOF2' : 'licence')
      expect(await acquireBrandFonts(brand, root, fetched)).toMatchObject([
        { status: 'failed', reason: 'assets/fonts/syne leads to another computer' },
      ])
      expect(followed().filter((file) => /[\\/](?:\.taste|assets)(?:[\\/]|$)/.test(file))).toEqual(
        [],
      )
    },
  )
})
