import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CrashGuard, REPEATED_CRASH_MS } from './crash-guard.js'

let folder: string
let file: string
let clock: number
const guard = () => new CrashGuard(file, () => clock)

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'syntax-crash-guard-'))
  file = path.join(folder, 'recent-crashes.json')
  clock = 1_000_000
})
afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('crash guard', () => {
  it('lets the first crash bring the same chat back, and stops after the second', () => {
    const now = guard()
    expect(now.take()).toBe(false)
    now.crashed()
    expect(now.take()).toBe(false)
    clock += 60_000
    now.crashed()
    expect(now.repeated()).toBe(true)
    expect(now.take()).toBe(true)
    // Once: the page that asked starts without the chat, the next one as always.
    expect(now.take()).toBe(false)
  })

  it('counts across a restart of the app', () => {
    guard().crashed()
    clock += 30_000
    guard().crashed()
    expect(guard().take()).toBe(true)
    expect(guard().take()).toBe(false)
  })

  it('does not take two crashes far apart for the same trouble', () => {
    const now = guard()
    now.crashed()
    clock += REPEATED_CRASH_MS
    now.crashed()
    expect(now.repeated()).toBe(false)
  })

  it('starts from nothing with a damaged file', async () => {
    await writeFile(file, '{"at":')
    expect(guard().repeated()).toBe(false)
    await writeFile(file, '["a", null, 5]')
    expect(guard().repeated()).toBe(false)
  })
})
