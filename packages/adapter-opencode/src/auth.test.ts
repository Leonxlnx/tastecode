import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  OPENCODE_AUTH_TIMEOUT_MS,
  openCodeAccount,
  parseOpenCodeAuthJson,
  parseOpenCodeAuthList,
} from './auth.js'

/** `opencode auth list` 1.18.13 on Windows through pipes, colour codes kept (2026-10-17). */
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/opencode-auth-list-${name}1.18.13.txt`, import.meta.url), 'utf8')

const answering = (stdout: string, code: number | null = 0) =>
  vi.fn(async (_command: string, _args: string[], _timeoutMs?: number) => ({ code, stdout }))

describe('parseOpenCodeAuthList', () => {
  it('counts stored credentials and provider keys in the environment', () => {
    expect(parseOpenCodeAuthList(fixture(''))).toEqual({ credentials: 1, environment: 0 })
    expect(parseOpenCodeAuthList(fixture('env-only-'))).toEqual({ credentials: 0, environment: 1 })
    expect(parseOpenCodeAuthList(fixture('with-env-'))).toEqual({ credentials: 1, environment: 2 })
    expect(parseOpenCodeAuthList(fixture('empty-'))).toEqual({ credentials: 0, environment: 0 })
  })

  it('reads the box glyphs a terminal draws as well', () => {
    const drawn = [
      '┌  Credentials ~/.local/share/opencode/auth.json',
      '│',
      '●  Anthropic oauth',
      '│',
      '└  1 credentials',
      '',
    ].join('\n')
    expect(parseOpenCodeAuthList(drawn)).toEqual({ credentials: 1, environment: 0 })
  })

  it('cannot tell from output in another shape', () => {
    expect(parseOpenCodeAuthList('')).toBeUndefined()
    expect(parseOpenCodeAuthList('Usage: opencode auth <command>\n')).toBeUndefined()
  })
})

describe('parseOpenCodeAuthJson', () => {
  it('counts one credential per stored connection, environment keys apart', () => {
    expect(
      parseOpenCodeAuthJson(
        JSON.stringify([
          {
            id: 'opencode',
            connections: [
              { type: 'credential', id: 'cred_1', method: 'oauth' },
              { type: 'credential', id: 'cred_2', method: 'oauth' },
            ],
          },
          { id: 'other', connections: [{ type: 'environment', id: 'env_1' }] },
        ]),
      ),
    ).toEqual({ credentials: 2, environment: 1 })
  })

  it('accepts an integration with no connection at all', () => {
    expect(parseOpenCodeAuthJson(JSON.stringify([{ id: 'idle' }]))).toEqual({
      credentials: 0,
      environment: 0,
    })
  })

  it('cannot tell from text that is not that JSON', () => {
    expect(parseOpenCodeAuthJson('')).toBeUndefined()
    expect(parseOpenCodeAuthJson('Usage: opencode auth list\n')).toBeUndefined()
    expect(parseOpenCodeAuthJson(JSON.stringify({ data: [] }))).toBeUndefined()
  })
})

describe('openCodeAccount', () => {
  it('is signed in with one connected model provider', async () => {
    const run = answering(fixture(''))
    await expect(openCodeAccount(run)).resolves.toEqual({ signedIn: true })
    expect(run).toHaveBeenCalledWith(
      'opencode',
      ['auth', 'list', '--format', 'json'],
      OPENCODE_AUTH_TIMEOUT_MS,
    )
    expect(run).toHaveBeenCalledWith('opencode', ['auth', 'list'], OPENCODE_AUTH_TIMEOUT_MS)
    expect(OPENCODE_AUTH_TIMEOUT_MS).toBe(60_000)
  })

  it('reads the JSON listing 2.4 prints', async () => {
    // 2.4 replaced the "N credentials" line with one entry per integration, so
    // the text reader found no count and the account check always failed.
    const run = vi.fn(async (_command: string, args: string[]) =>
      args.includes('--format')
        ? {
            code: 0,
            stdout: JSON.stringify([
              { id: 'opencode', connections: [{ type: 'credential', method: 'oauth' }] },
            ]),
          }
        : { code: 0, stdout: 'opencode_console  opencode_console  stored\n' },
    )
    await expect(openCodeAccount(run)).resolves.toEqual({ signedIn: true })
    // The plain listing is never asked: the JSON answered.
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('is signed out when 2.4 lists no connection', async () => {
    const run = vi.fn(async (_command: string, args: string[]) => ({
      code: 0,
      stdout: args.includes('--format') ? JSON.stringify([]) : '',
    }))
    await expect(openCodeAccount(run)).resolves.toEqual({ signedIn: false })
  })

  it('is signed in with only a provider key in the environment', async () => {
    await expect(openCodeAccount(answering(fixture('env-only-')))).resolves.toEqual({
      signedIn: true,
    })
  })

  it('is signed out with no credential and no provider key', async () => {
    await expect(openCodeAccount(answering(fixture('empty-')))).resolves.toEqual({
      signedIn: false,
    })
  })

  it('is ready when opencode models lists free or local models despite no stored credential (S118)', async () => {
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (args[0] === 'auth' && args.includes('--format')) return { code: 0, stdout: '[]' }
      if (args[0] === 'models') {
        return { code: 0, stdout: 'opencode/big-pickle\nollama/llama2:latest\n' }
      }
      return { code: 0, stdout: '' }
    })
    await expect(openCodeAccount(run)).resolves.toEqual({ signedIn: true })
    expect(run).toHaveBeenCalledWith('opencode', ['models'], OPENCODE_AUTH_TIMEOUT_MS)
  })

  it('rejects when opencode models fails after an empty auth listing so unknown state is kept (S118)', async () => {
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (args[0] === 'auth' && args.includes('--format')) return { code: 0, stdout: '[]' }
      if (args[0] === 'models') return { code: 1, stdout: '' }
      return { code: 0, stdout: '' }
    })
    await expect(openCodeAccount(run)).rejects.toThrow('opencode models exited with code 1')
  })

  it('rejects what it cannot read, so the last known answer can stand', async () => {
    await expect(openCodeAccount(answering('', 1))).rejects.toThrow(
      'opencode auth list exited with code 1',
    )
    await expect(openCodeAccount(answering('something else\n'))).rejects.toThrow(
      'printed no credential count',
    )
  })
})
