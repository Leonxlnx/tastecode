import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushSettingsFiles, saveSettingsFile, settingsFilesPending } from './settings-file.js'

vi.mock('node:fs/promises', { spy: true })

const actualWriteFile = (
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
).writeFile
let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'tastecode-settings-file-'))
})
afterEach(async () => {
  await flushSettingsFiles()
  vi.mocked(fsPromises.writeFile).mockReset()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** Holds every write until the test releases it, so completions happen when the test says. */
function gatedWrites() {
  const gates: Array<() => void> = []
  const written: string[] = []
  vi.mocked(fsPromises.writeFile).mockImplementation(async (file, data, options) => {
    await new Promise<void>((resolve) => gates.push(resolve))
    written.push(String(data))
    return actualWriteFile(file, data, options)
  })
  const started = () => vi.waitFor(() => expect(gates.length).toBeGreaterThan(0))
  const release = async () => {
    await started()
    gates.shift()?.()
  }
  return { written, started, release }
}

it('writes one value at a time and ends with the newest, skipping overtaken ones', async () => {
  const file = path.join(root, 'nested', 'state.json')
  const { written, started, release } = gatedWrites()
  saveSettingsFile(file, 'first\n')
  await started()
  // Both arrive while the first write is still running; only the newer is written next.
  saveSettingsFile(file, 'second\n')
  saveSettingsFile(file, 'third\n')
  expect(settingsFilesPending()).toBe(true)
  await release()
  await release()
  await flushSettingsFiles()
  expect(written).toEqual(['first\n', 'third\n'])
  expect(readFileSync(file, 'utf8')).toBe('third\n')
  expect(settingsFilesPending()).toBe(false)

  // The value already on disk is not written again.
  saveSettingsFile(file, 'third\n')
  await flushSettingsFiles()
  expect(written).toEqual(['first\n', 'third\n'])
})

it('keeps a slow file from holding back another one', async () => {
  const slow = path.join(root, 'slow.json')
  const fast = path.join(root, 'fast.json')
  const gates: Array<() => void> = []
  vi.mocked(fsPromises.writeFile).mockImplementation(async (file, data, options) => {
    if (file === slow) await new Promise<void>((resolve) => gates.push(resolve))
    return actualWriteFile(file, data, options)
  })
  saveSettingsFile(slow, 'slow\n')
  saveSettingsFile(fast, 'fast\n')
  await vi.waitFor(() => expect(readFileSync(fast, 'utf8')).toBe('fast\n'))
  expect(settingsFilesPending()).toBe(true)
  await vi.waitFor(() => expect(gates).toHaveLength(1))
  gates[0]!()
  await flushSettingsFiles()
  expect(readFileSync(slow, 'utf8')).toBe('slow\n')
})

it('reports a failed write and writes the same value again when asked', async () => {
  const file = path.join(root, 'theme.json')
  const failure = new Error('disk full')
  vi.mocked(fsPromises.writeFile).mockRejectedValueOnce(failure)
  const onError = vi.fn()
  saveSettingsFile(file, 'dark\n', onError)
  await flushSettingsFiles()
  expect(onError).toHaveBeenCalledWith(failure)
  saveSettingsFile(file, 'dark\n', onError)
  await flushSettingsFiles()
  expect(readFileSync(file, 'utf8')).toBe('dark\n')
  expect(onError).toHaveBeenCalledOnce()
})
