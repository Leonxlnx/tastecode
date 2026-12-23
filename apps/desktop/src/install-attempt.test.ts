import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InstallAttempt } from './install-attempt.js'

let folder: string
let file: string
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'syntax-install-attempt-'))
  file = path.join(folder, 'update-install.json')
})
afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('the last install attempt', () => {
  it('failed when the app is still in the version it had, until the update takes', () => {
    expect(new InstallAttempt(file, '0.6.3').failedVersion).toBeUndefined()
    new InstallAttempt(file, '0.6.3').started('0.6.4')
    expect(new InstallAttempt(file, '0.6.3').failedVersion).toBe('0.6.4')
    expect(new InstallAttempt(file, '0.6.3').failedVersion).toBe('0.6.4')
  })

  it('is forgotten once another version runs', async () => {
    new InstallAttempt(file, '0.6.3').started('0.6.4')
    expect(new InstallAttempt(file, '0.6.4').failedVersion).toBeUndefined()
    expect(await readdir(folder)).toEqual([])
    // Installed by hand, past the version that failed.
    new InstallAttempt(file, '0.6.3').started('0.6.4')
    expect(new InstallAttempt(file, '0.6.5').failedVersion).toBeUndefined()
  })

  it('is nothing with a damaged file', async () => {
    await writeFile(file, '{"version":')
    expect(new InstallAttempt(file, '0.6.3').failedVersion).toBeUndefined()
    await writeFile(file, '{"version":4}')
    expect(new InstallAttempt(file, '0.6.3').failedVersion).toBeUndefined()
  })
})
