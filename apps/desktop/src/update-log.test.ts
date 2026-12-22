import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalDiagnostics } from './local-diagnostics.js'
import { updaterLogger } from './update-log.js'

let directory: string | undefined
afterEach(() => {
  vi.restoreAllMocks()
  if (directory) rmSync(directory, { recursive: true, force: true })
  directory = undefined
})

describe('what electron-updater says', () => {
  it('names the host of an address and nothing after it', () => {
    const said: string[] = []
    const logger = updaterLogger((text) => said.push(text))
    logger.info('Checking for update')
    logger.info('Found version 0.6.4 (url: app.exe)')
    logger.info(
      'Downloading update from https://objects.example.com/a/b.exe?X-Signature=abc&sp=r, http://127.0.0.1:5123/0f9a/update.exe',
    )
    logger.warn('Proxy https://user:pass@proxy.example.com:8080/x refused')
    logger.error(new Error('404 "GET https://api.example.com/repos?access=abc"'))
    expect(said.slice(0, 4)).toEqual([
      'Checking for update',
      'Found version 0.6.4 (url: app.exe)',
      'Downloading update from https://objects.example.com, http://127.0.0.1:5123',
      'Proxy https://proxy.example.com:8080 refused',
    ])
    expect(said[4]).toContain('404 "GET https://api.example.com"')
    expect(said[4]).not.toContain('access=')
  })

  it('goes to the diagnostics log and never to the console', async () => {
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    )
    directory = mkdtempSync(path.join(os.tmpdir(), 'tastecode-update-log-'))
    const diagnostics = new LocalDiagnostics(directory)
    await diagnostics.setEnabled(true)
    const written: Array<Promise<void>> = []
    const logger = updaterLogger((text) => written.push(diagnostics.record('updater', text)))
    logger.info('Checking for update')
    logger.error('x'.repeat(100_000))
    await Promise.all(written)
    const log = readFileSync(path.join(directory, 'errors.log'), 'utf8')
    expect(log).toContain('[updater] Checking for update')
    expect(log.length).toBeLessThan(10_000)
    for (const one of consoles) expect(one).not.toHaveBeenCalled()
    // A failure reported beside it is kept the same way.
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
    expect(main).toContain("diagnostics?.record('updater', updateLogText(cause))")
    // Set as the updater is made, before it says anything.
    const source = readFileSync(new URL('./release-updater.ts', import.meta.url), 'utf8')
    expect(source).toContain('updater.logger = updaterLogger(release.log)')
  })
})
