import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { previewFeedFor, previewRepository, readGhToken } from './preview-channel.js'

const TOKEN = `gho_${'x'.repeat(36)}`

function fakeGh(output: string | undefined, code = 0) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn(() => true),
  })
  setImmediate(() => {
    if (output !== undefined) child.stdout.write(output)
    child.stderr.write('some gh diagnostics\n')
    child.emit('close', code)
  })
  return child as unknown as ChildProcessWithoutNullStreams
}

describe('preview feed selection', () => {
  it('never asks gh in a release build', async () => {
    const readToken = vi.fn(async () => TOKEN)
    expect(previewFeedFor('release', readToken)).toBeUndefined()
    expect(previewFeedFor(undefined, readToken)).toBeUndefined()
    expect(readToken).not.toHaveBeenCalled()
  })

  it('gives a developer build the private repository and asks for a token only when checking', async () => {
    const readToken = vi.fn(async () => TOKEN)
    const feed = previewFeedFor('dev', readToken)
    expect(feed?.repository).toBe(previewRepository)
    expect(previewRepository).toBe('Leonxlnx/tastecode-preview')
    expect(readToken).not.toHaveBeenCalled()
    await expect(feed?.token()).resolves.toBe(TOKEN)
    expect(readToken).toHaveBeenCalledTimes(1)
  })
})

describe('reading the GitHub CLI token', () => {
  it('asks gh for the github.com token and returns it trimmed', async () => {
    const spawn = vi.fn(() => fakeGh(`${TOKEN}\n`))
    await expect(readGhToken(spawn)).resolves.toBe(TOKEN)
    expect(spawn).toHaveBeenCalledWith('gh', ['auth', 'token', '--hostname', 'github.com'])
  })

  it.each([
    ['signed out', () => fakeGh('', 1)],
    ['an error exit with output', () => fakeGh(`${TOKEN}\n`, 4)],
    ['unexpected output', () => fakeGh('not logged in to any hosts\n', 0)],
  ])('means no token when gh is %s', async (_case, child) => {
    await expect(readGhToken(child)).resolves.toBeUndefined()
  })

  it('means no token when gh is missing', async () => {
    const missing = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn(() => true),
    })
    setImmediate(() => missing.emit('error', new Error('spawn gh ENOENT')))
    await expect(
      readGhToken(() => missing as unknown as ChildProcessWithoutNullStreams),
    ).resolves.toBeUndefined()
    await expect(
      readGhToken(() => {
        throw new Error('EINVAL')
      }),
    ).resolves.toBeUndefined()
  })

  it('gives up on a gh that does not answer and stops it', async () => {
    const hung = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn(() => true),
    })
    await expect(
      readGhToken(() => hung as unknown as ChildProcessWithoutNullStreams, 20),
    ).resolves.toBeUndefined()
    expect(hung.kill).toHaveBeenCalled()
  })
})
