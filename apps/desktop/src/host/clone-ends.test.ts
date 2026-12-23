import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneProject } from './projects'

// With the real git: the helper it starts for a web address is the part that went on.
describe('a clone called off while the server says nothing', () => {
  let parent: string
  let server: Server
  const sockets: Socket[] = []
  beforeEach(async () => {
    parent = mkdtempSync(join(tmpdir(), 'edge-clone-ends-'))
    for (const name of ['NO_PROXY', 'no_proxy']) vi.stubEnv(name, '127.0.0.1')
    // Takes the connection and never answers, as a server behind a dead network does.
    server = createServer((socket) => {
      socket.on('error', () => {})
      socket.resume()
      sockets.push(socket)
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    for (const socket of sockets.splice(0)) socket.destroy()
    await new Promise((done) => server.close(done))
    rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  it('ends git and its helper, and answers with the folder gone', async () => {
    const stop = new AbortController()
    const { port } = server.address() as AddressInfo
    const cloning = cloneProject(
      parent,
      `https://127.0.0.1:${port}/shop.git`,
      undefined,
      stop.signal,
    )
    await vi.waitFor(() => expect(sockets).toHaveLength(1), { timeout: 60_000, interval: 50 })
    expect(existsSync(join(parent, 'shop'))).toBe(true)
    const helperGone = new Promise((done) => sockets[0]!.once('close', done))
    stop.abort()
    await expect(cloning).resolves.toEqual({ error: 'The clone was cancelled.' })
    await helperGone
    expect(existsSync(join(parent, 'shop'))).toBe(false)
  }, 120_000)
})
