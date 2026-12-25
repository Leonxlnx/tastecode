import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'

const peers = vi.hoisted(() => ({
  queued: [] as FakeCodexRpc[],
  spawned: 0,
  failures: [] as ((error: Error) => void)[],
}))
vi.mock('@harness/proc', async (original) => ({
  ...(await original<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor(...args: unknown[]) {
      peers.spawned += 1
      const options = args[2] as { onFailure?: (error: Error) => void } | undefined
      if (options?.onFailure) peers.failures.push(options.onFailure)
      const rpc = peers.queued.shift()
      if (!rpc) throw new Error('unexpected Codex process')
      return rpc
    }
  },
}))

afterEach(() => {
  peers.queued = []
  peers.spawned = 0
  peers.failures = []
  vi.useRealTimers()
})

const timedOut = () =>
  new FakeCodexRpc(() => Promise.reject(new Error('Codex request timed out: initialize')))

const stuck = (rpc: FakeCodexRpc) => {
  rpc.dispose = () =>
    Promise.reject(new Error('Owned process group did not stop after forced termination'))
  return rpc
}

describe('Codex initialization recovery', () => {
  it('shares concurrent startup and finishes cleanup before retrying once', async () => {
    const first = timedOut()
    const cleanup = Promise.withResolvers<void>()
    first.dispose = vi.fn(() => cleanup.promise)
    const recovered = new FakeCodexRpc()
    peers.queued.push(first, recovered)
    const adapter = new CodexAdapter()
    try {
      const requests = [adapter.start(), adapter.start(), adapter.start()]
      await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledOnce())
      expect(peers.spawned).toBe(1)
      cleanup.resolve()
      await Promise.all(requests)
      expect(peers.spawned).toBe(2)
      expect(recovered.calls).toEqual([
        expect.objectContaining({ method: 'initialize', timeoutMs: 30_000 }),
      ])
      await adapter.start()
      expect(peers.spawned).toBe(2)
    } finally {
      cleanup.resolve()
      await adapter.dispose()
    }
  })

  it('allows a cold initialization to take longer than an account read', async () => {
    vi.useFakeTimers()
    const peer = new FakeCodexRpc(
      () => new Promise((resolve) => setTimeout(() => resolve({}), 15_000)),
    )
    peers.queued.push(peer)
    const adapter = new CodexAdapter()
    try {
      const ready = adapter.start()
      await vi.advanceTimersByTimeAsync(15_000)
      await ready
      expect(peers.spawned).toBe(1)
      expect(peer.calls[0]?.timeoutMs).toBeGreaterThan(15_000)
    } finally {
      await adapter.dispose()
    }
  })

  it('stops after two initialization timeouts and disposes both processes', async () => {
    const first = timedOut()
    const second = timedOut()
    peers.queued.push(first, second)
    const adapter = new CodexAdapter()
    // In words for the person: a chat gives them as the reason its message was not sent.
    await expect(adapter.start()).rejects.toThrow(
      'Codex did not start in time. It may be updating, or the computer is busy. Try again.',
    )
    expect(peers.spawned).toBe(2)
    expect([first.disposals, second.disposals]).toEqual([1, 1])
    await adapter.dispose()
  })

  it('keeps the timeout and retries when the timed-out process refuses to stop', async () => {
    const recovered = new FakeCodexRpc()
    peers.queued.push(stuck(timedOut()), recovered)
    const adapter = new CodexAdapter()
    const logs: string[] = []
    adapter.on('log', (line) => logs.push(line))
    try {
      await adapter.start()
      expect(peers.spawned).toBe(2)
      expect(logs).toContainEqual(expect.stringContaining('did not stop after forced termination'))
    } finally {
      await adapter.dispose()
    }
  })

  it('replaces a crashed process even when the old one refuses to stop', async () => {
    const replacement = new FakeCodexRpc((method) =>
      method === 'account/read' ? { account: { type: 'apiKey' } } : {},
    )
    peers.queued.push(stuck(new FakeCodexRpc()), replacement)
    const adapter = new CodexAdapter()
    try {
      await adapter.start()
      peers.failures[0]!(new Error('Codex exited'))

      await expect(adapter.account()).resolves.toEqual({ signedIn: true, plan: 'API key' })
      await expect(adapter.account()).resolves.toEqual({ signedIn: true, plan: 'API key' })
      expect(peers.spawned).toBe(2)
    } finally {
      await adapter.dispose()
    }
  })

  it('does not retry explicit protocol failures', async () => {
    const peer = new FakeCodexRpc(() => Promise.reject(new Error('unsupported client')))
    peers.queued.push(peer)
    const adapter = new CodexAdapter()
    await expect(adapter.start()).rejects.toThrow('unsupported client')
    expect(peers.spawned).toBe(1)
    expect(peer.disposals).toBe(1)
    await adapter.dispose()
  })

  it('does not restart a process after disposal cancels pending recovery', async () => {
    const first = timedOut()
    const cleanup = Promise.withResolvers<void>()
    first.dispose = vi.fn(() => cleanup.promise)
    peers.queued.push(first)
    const adapter = new CodexAdapter()
    const rejected = expect(adapter.start()).rejects.toThrow('timed out')
    await vi.waitFor(() => expect(first.dispose).toHaveBeenCalledOnce())
    const stopped = adapter.dispose()
    cleanup.resolve()
    await Promise.all([stopped, rejected])
    expect(peers.spawned).toBe(1)
  })
})

describe('Codex refusing to start', () => {
  // codex-cli 0.166 started with CODEX_HOME naming a folder that does not exist (QA bug 29):
  // stderr as captured from the binary (it quotes the path with doubled backslashes), then exit
  // code 1 before initialize is answered.
  const home = String.raw`E:\\run\\home\\.codex`
  /** A process that writes `chunks` to stderr as they come, then ends with `exit`. */
  const refusing = (chunks: string[], exit = new Error('Codex exited (code 1)')) => {
    const peer: FakeCodexRpc = new FakeCodexRpc(() => {
      for (const chunk of chunks) peer.emitStderr(chunk)
      return Promise.reject(exit)
    })
    return peer
  }

  it("names Codex's own reason when the process exits instead of starting", async () => {
    peers.queued.push(
      refusing([
        `WARNING: proceeding, even though we could not create PATH aliases: CODEX_HOME points to "${home}", but that path does not exist\n`,
        // A pipe may hand one line over in two chunks.
        'Error: CODEX_HOME points to "',
        `${home}", but that path does not exist\n`,
      ]),
    )
    const adapter = new CodexAdapter()
    const logs: string[] = []
    adapter.on('log', (line) => logs.push(line))
    const error = await adapter.start().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(
      `Codex exited (code 1): CODEX_HOME points to "${home}", but that path does not exist`,
    )
    expect((error as Error).cause).toEqual(new Error('Codex exited (code 1)'))
    expect(peers.spawned).toBe(1)
    expect(logs).toContainEqual(expect.stringContaining('Error: CODEX_HOME points to'))
    await adapter.dispose()
  })

  it("takes clap's lowercase error line and ignores the usage text after it", async () => {
    peers.queued.push(
      refusing(
        [
          "error: unexpected argument '--enable' found\n\nUsage: codex app-server [OPTIONS]\n\nFor more information, try '--help'.\n",
        ],
        new Error('Codex exited (code 2)'),
      ),
    )
    const adapter = new CodexAdapter()
    await expect(adapter.start()).rejects.toThrow(
      "Codex exited (code 2): unexpected argument '--enable' found",
    )
    await adapter.dispose()
  })

  it('keeps the bare exit when Codex gave no reason, and other failures as they are', async () => {
    peers.queued.push(refusing(['some startup noise\n']))
    const quiet = new CodexAdapter()
    const bare = await quiet.start().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    expect((bare as Error).message).toBe('Codex exited (code 1)')
    // The server says the chat's agent couldn't start from this code, with its last line.
    expect(bare).toMatchObject({ startExitCode: 1, startExitDetail: 'some startup noise' })
    await quiet.dispose()

    peers.queued.push(refusing(['Error: not the reason\n'], new Error('unsupported client')))
    const other = new CodexAdapter()
    const unsupported = await other.start().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    expect(unsupported).toEqual(new Error('unsupported client'))
    expect(unsupported).not.toHaveProperty('startExitCode')
    await other.dispose()
  })

  it('marks the code alone when Codex wrote nothing, and keeps the last coloured line plain', async () => {
    peers.queued.push(refusing([]))
    const silent = new CodexAdapter()
    const quiet = await silent.start().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    expect(quiet).toMatchObject({ startExitCode: 1 })
    expect(quiet).not.toHaveProperty('startExitDetail')
    await silent.dispose()

    peers.queued.push(
      refusing(['\u001b[2mloading\u001b[0m\n', '\u001b[31mthread panicked\u001b[0m\n\n']),
    )
    const loud = new CodexAdapter()
    const said = await loud.start().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    expect(said).toMatchObject({ startExitCode: 1, startExitDetail: 'thread panicked' })
    await loud.dispose()
  })

  it('marks no exit code when Codex gave its reason', async () => {
    peers.queued.push(refusing(["error: unexpected argument '--enable' found\n"]))
    const adapter = new CodexAdapter()
    const error = await adapter.start().then(
      () => undefined,
      (cause: unknown) => cause,
    )
    expect(error).not.toHaveProperty('startExitCode')
    await adapter.dispose()
  })
})
