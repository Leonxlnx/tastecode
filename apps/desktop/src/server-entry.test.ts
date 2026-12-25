import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildServer, readAtStart } from '../scripts/build-server.js'
import { packagedServerEntry } from './server-entry.js'

const here = path.dirname(fileURLToPath(import.meta.url))

describe('what the packaged app starts its server from', () => {
  const compiled = path.join('app', 'node_modules', '@harness', 'server', 'dist', 'main.js')
  const packaged = path.join(path.dirname(compiled), 'packaged.js')

  it('takes the packaged server beside the compiled one, and the compiled one without it', () => {
    expect(packagedServerEntry(compiled, (file) => file === packaged)).toBe(packaged)
    expect(packagedServerEntry(compiled, () => false)).toBe(compiled)
  })

  it('is made by every build of the desktop app, after the server is compiled', () => {
    const manifest = JSON.parse(readFileSync(path.join(here, '../package.json'), 'utf8')) as {
      scripts: Record<string, string>
      build: { files: string[] }
    }
    expect(manifest.scripts['build']).toMatch(/^tsc -b && .*node scripts\/build-server\.js/)
    for (const name of ['dist', 'dist:dir', 'dist:release'])
      expect(manifest.scripts[name]).toContain('pnpm -w build')
    // Nothing the package leaves out has its name.
    expect(manifest.build.files.filter((rule) => rule.includes('packaged'))).toEqual([])
  })
})

describe('the packaged server', () => {
  let outdir = ''
  let read: string[] = []
  let text = ''

  beforeAll(async () => {
    outdir = mkdtempSync(path.join(tmpdir(), 'packaged-server-'))
    const { metafile } = await buildServer(outdir)
    read = readAtStart(metafile)
    text = Object.keys(metafile.outputs)
      .map((file) => readFileSync(path.resolve(file), 'utf8'))
      .join('\n')
  }, 120_000)
  afterAll(() => rmSync(outdir, { recursive: true, force: true }))

  it('reads a few files before it listens, not one for each module', () => {
    // 24 when this was written, of 322 compiled ones.
    expect(read.length).toBeLessThanOrEqual(40)
  })

  it('finds what other packages keep beside their own code in those packages', () => {
    expect(text).toContain(
      'new URL("./history-worker.js",new URL("./history.js",import.meta.resolve("@harness/adapter-claude-code")).href)',
    )
  })
})
