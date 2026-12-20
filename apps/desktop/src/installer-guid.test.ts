import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  build: { appId: string; nsis: { guid?: string } }
}

/** electron-builder's namespace for the GUID it derives from the app id (NsisTarget.js). */
const ELECTRON_BUILDER_NAMESPACE = '50e065bc-3134-11e6-9bab-38c9862bdaf3'

/** RFC 4122 name-based UUID, version 5 (SHA-1), as builder-util-runtime's UUID.v5 makes it. */
function uuidV5(name: string, namespace: string): string {
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest()
  hash[6] = (hash[6]! & 0x0f) | 0x50
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-')
}

/**
 * The Windows installer finds an earlier install, and replaces it in place, by this GUID: it
 * names HKCU\Software\<GUID> (the install folder) and the Uninstall entry. Every installed
 * copy up to 0.5.1 was made with the GUID electron-builder derives from the app id, so the
 * pinned value must stay that one, whatever the product is called; a different GUID installs
 * a second copy beside the first.
 */
describe('Windows installer GUID', () => {
  it('is pinned to the value every earlier installer derived from the app id', () => {
    expect(manifest.build.appId).toBe('dev.tastecode.desktop')
    expect(manifest.build.nsis.guid).toBe('0da4cbbd-ff4f-5a10-9bf1-241640cc5fb1')
    expect(uuidV5(manifest.build.appId, ELECTRON_BUILDER_NAMESPACE)).toBe(manifest.build.nsis.guid)
  })
})
