import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnCli } from '@harness/proc/cli'
import { killTree } from '@harness/proc/kill'
import { gitGuardEnvironment } from '@harness/proc/git'
import { GhError, runGh } from './pull-requests.js'

vi.mock('@harness/proc/cli', () => ({ spawnCli: vi.fn(), isInstalled: vi.fn() }))
vi.mock('@harness/proc/kill', () => ({ killTree: vi.fn(async () => {}) }))
afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

function processFixture() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
  })
  vi.mocked(spawnCli).mockReturnValue(child as ReturnType<typeof spawnCli>)
  return child
}

describe('GitHub CLI in a folder of the user', () => {
  it('works there, with the guards for the git it runs and git speaking English', async () => {
    const child = processFixture()
    const output = runGh(['pr', 'checkout', '7'], { cwd: '/work/app' })
    child.emit('close', 0)
    await output
    expect(spawnCli).toHaveBeenCalledExactlyOnceWith('gh', ['pr', 'checkout', '7'], {
      cwd: '/work/app',
      env: expect.objectContaining({ ...gitGuardEnvironment(), LC_ALL: 'C' }),
    })
  })

  it('keeps everything it said when it fails, for the reason further down', async () => {
    const child = processFixture()
    const output = runGh(['pr', 'checkout', '7'], { cwd: '/work/app' })
    child.stderr.write('From https://github.com/owner/app\n')
    child.stderr.write('error: the reason\nfailed to run git: exit status 1\n')
    child.emit('close', 1)
    const error: unknown = await output.catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(GhError)
    expect((error as GhError).stderr).toContain('error: the reason')
  })
})

describe('GitHub CLI binary image output', () => {
  it('rejects a broken stdin pipe once and keeps later pipe errors handled', async () => {
    const child = processFixture()
    const output = runGh(['api', '--input', '-'], { stdin: 'body'.repeat(100_000) })
    const rejection = expect(output).rejects.toThrow('stopped accepting request input')

    expect(() =>
      child.stdin.emit(
        'error',
        Object.assign(new Error('write EPIPE'), {
          code: 'EPIPE',
        }),
      ),
    ).not.toThrow()
    child.emit('close', 1)
    await rejection
    expect(() => child.stdin.emit('error', new Error('late EPIPE'))).not.toThrow()
    expect(killTree).toHaveBeenCalledOnce()
  })

  it('preserves non-UTF8 and split binary bytes', async () => {
    const child = processFixture()
    const output = runGh(['api', 'https://github.com/user-attachments/assets/example'], {
      encoding: 'base64',
    })
    const bytes = Buffer.from([0, 255, 137, 80, 78, 71, 13, 10, 128])
    child.stdout.write(bytes.subarray(0, 3))
    child.stdout.write(bytes.subarray(3))
    child.emit('close', 0)
    expect(Buffer.from(await output, 'base64')).toEqual(bytes)
    expect(killTree).toHaveBeenCalledOnce()
  })

  it('keeps the existing UTF8 output behavior', async () => {
    const child = processFixture()
    const output = runGh(['api', 'user'])
    const bytes = Buffer.from('{"name":"é"}')
    child.stdout.write(bytes.subarray(0, 10))
    child.stdout.write(bytes.subarray(10))
    child.emit('close', 0)
    expect(await output).toBe('{"name":"é"}')
  })

  it('kills oversized and timed-out binary reads', async () => {
    vi.useFakeTimers()
    const child = processFixture()
    const output = runGh(['api', 'image'], { encoding: 'base64', maxBytes: 8 })
    child.stdout.write(Buffer.alloc(9))
    await expect(output).rejects.toThrow('too large')
    processFixture()
    const pending = runGh(['api', 'image'], { encoding: 'base64', timeoutMs: 5 })
    const rejection = expect(pending).rejects.toThrow('did not respond')
    await vi.advanceTimersByTimeAsync(6)
    await rejection
    expect(killTree).toHaveBeenCalledTimes(2)
  })
})
