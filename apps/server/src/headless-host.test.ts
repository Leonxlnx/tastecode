import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, existsSync, mkdirSync, rmSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { askHostControl } from './headless-control.js'
import { createDeviceLink } from './device-link.js'

it('starts from an empty directory without Electron, pairs, revokes and stops from another terminal', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'syntax-host-test-'))
  const cwd = path.join(root, 'empty')
  const folder = path.join(root, 'profile')
  mkdirSync(cwd)
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = socket.address()
  const closed = once(socket, 'close')
  socket.close()
  await closed
  if (!address || typeof address === 'string') throw new Error('No test port.')
  const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
  const child = spawn(
    process.execPath,
    [
      '--import',
      loader,
      fileURLToPath(new URL('./cli.ts', import.meta.url)),
      'devices',
      'start',
      '--listen',
      '127.0.0.1',
      '--port',
      String(address.port),
      '--name',
      'Worker',
      '--allow-control',
    ],
    {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env['PATH'],
        SystemRoot: process.env['SystemRoot'],
        HOME: root,
        USERPROFILE: root,
        APPDATA: root,
        TMPDIR: root,
        TEMP: root,
        TMP: root,
        SYNTAX_HOST_HOME: folder,
      },
    },
  )
  const exit = once(child, 'exit')
  let output = ''
  child.stdout.on('data', (chunk) => {
    output += String(chunk)
  })
  child.stderr.on('data', (chunk) => {
    output += String(chunk)
  })
  const link = createDeviceLink({
    label: 'My desktop',
    keys: { get: () => undefined, set() {} },
    read: () => undefined,
    write() {},
    onRequest: async () => undefined,
    onChange() {},
  })
  try {
    await vi.waitFor(() => expect(output).toContain('Worker is hosting'), { timeout: 15000 })
    expect(readdirSync(cwd)).toEqual([])
    expect(output).not.toContain('syntax-device-1.')
    const code = await askHostControl(folder, { op: 'invite' })
    await link.pair(code)
    const id = link.status().peers[0]!.id
    expect(await link.request(id, { op: 'catalog' })).toMatchObject({
      host: { projects: [{ name: 'Workspace' }] },
    })
    const status = await askHostControl(folder, { op: 'status' })
    const pairedId = status.match(/([a-f0-9-]{36})  My desktop/)?.[1]
    expect(pairedId).toBeTruthy()
    await askHostControl(folder, { op: 'revoke', id: pairedId! })
    await expect(link.request(id, { op: 'catalog' })).rejects.toMatchObject({ code: 'not_paired' })
    await askHostControl(folder, { op: 'stop' })
    await vi.waitFor(() => expect(child.exitCode).toBe(0), { timeout: 5000 })
    expect(existsSync(path.join(folder, 'control.json'))).toBe(false)
    expect(output.includes(code)).toBe(false)
  } finally {
    await link.close()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exit
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30000)
