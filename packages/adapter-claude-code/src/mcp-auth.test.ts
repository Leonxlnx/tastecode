import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  removeClaudeMcpServer,
  signOutClaudeMcpServer,
  startClaudeMcpSignIn,
  type ClaudeMcpOAuthResult,
} from './mcp-auth.js'

const http = { type: 'http' as const, url: 'https://docs.test/mcp' }

/** Answers the way claude 2.1.336 answered the captured sign-in. */
function fakeQuery(initial: McpServerStatus['status'], config: McpServerStatus['config'] = http) {
  const state = { status: initial }
  const calls: string[] = []
  return {
    state,
    calls,
    query: {
      mcpServerStatus: vi.fn(async (): Promise<McpServerStatus[]> => [
        { name: 'docs', status: state.status, scope: 'user', ...(config ? { config } : {}) },
      ]),
      mcpClearAuth: vi.fn(async (name: string) => {
        calls.push(`clear:${name}`)
        state.status = 'needs-auth'
        return {}
      }),
      mcpAuthenticate: vi.fn(async (name: string) => {
        calls.push(`authenticate:${name}`)
        return {
          authUrl: 'https://auth.test/authorize?state=1',
          requiresUserAction: true,
          callbackExpected: true,
        }
      }),
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('startClaudeMcpSignIn', () => {
  it('reports success once the server connects after the redirect', async () => {
    vi.useFakeTimers()
    const { query, state, calls } = fakeQuery('needs-auth')
    const results: ClaudeMcpOAuthResult[] = []
    const signIn = await startClaudeMcpSignIn(query, 'docs', {
      onComplete: (result) => results.push(result),
      pollMs: 100,
    })
    expect(signIn.authUrl).toBe('https://auth.test/authorize?state=1')
    expect(calls).toEqual(['authenticate:docs'])

    await vi.advanceTimersByTimeAsync(250)
    expect(results).toEqual([])
    state.status = 'connected'
    await vi.advanceTimersByTimeAsync(100)
    expect(results).toEqual([
      { serverId: 'docs', loginId: signIn.loginId, success: true, error: null },
    ])
  })

  it('clears a connected server first, so only the new connection counts', async () => {
    vi.useFakeTimers()
    const { query, state, calls } = fakeQuery('connected')
    const results: ClaudeMcpOAuthResult[] = []
    await startClaudeMcpSignIn(query, 'docs', {
      onComplete: (result) => results.push(result),
      pollMs: 100,
    })
    expect(calls).toEqual(['clear:docs', 'authenticate:docs'])
    await vi.advanceTimersByTimeAsync(300)
    expect(results).toEqual([])
    state.status = 'connected'
    await vi.advanceTimersByTimeAsync(100)
    expect(results.map((result) => result.success)).toEqual([true])
  })

  it('gives up after the time limit and when the process stops', async () => {
    vi.useFakeTimers()
    const timedOut: ClaudeMcpOAuthResult[] = []
    await startClaudeMcpSignIn(fakeQuery('needs-auth').query, 'docs', {
      onComplete: (result) => timedOut.push(result),
      pollMs: 100,
      timeoutMs: 250,
    })
    await vi.advanceTimersByTimeAsync(400)
    expect(timedOut.map(({ success, error }) => [success, error])).toEqual([
      [false, 'MCP sign-in timed out.'],
    ])

    let live = true
    const stopped: ClaudeMcpOAuthResult[] = []
    await startClaudeMcpSignIn(fakeQuery('needs-auth').query, 'docs', {
      onComplete: (result) => stopped.push(result),
      isLive: () => live,
      pollMs: 100,
    })
    live = false
    await vi.advanceTimersByTimeAsync(100)
    expect(stopped.map(({ success, error }) => [success, error])).toEqual([
      [false, 'Claude Code stopped before the MCP sign-in finished.'],
    ])
  })

  it('reports nothing after it was stopped', async () => {
    vi.useFakeTimers()
    const { query, state } = fakeQuery('needs-auth')
    const onComplete = vi.fn()
    const signIn = await startClaudeMcpSignIn(query, 'docs', { onComplete, pollMs: 100 })
    signIn.stop()
    state.status = 'connected'
    await vi.advanceTimersByTimeAsync(500)
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('refuses what it cannot finish', async () => {
    const onComplete = vi.fn()
    await expect(
      startClaudeMcpSignIn(fakeQuery('needs-auth').query, 'other', { onComplete }),
    ).rejects.toThrow('Claude Code has no MCP server named "other".')

    const connector = fakeQuery('needs-auth', {
      type: 'claudeai-proxy',
      url: 'https://proxy.test/x',
      id: 'mcpsrv_1',
    })
    await expect(startClaudeMcpSignIn(connector.query, 'docs', { onComplete })).rejects.toThrow(
      'is a claude.ai connector',
    )
    expect(connector.calls).toEqual([])

    const { mcpServerStatus } = fakeQuery('needs-auth').query
    await expect(startClaudeMcpSignIn({ mcpServerStatus }, 'docs', { onComplete })).rejects.toThrow(
      'Update Claude Code',
    )

    const silent = fakeQuery('needs-auth')
    silent.query.mcpAuthenticate.mockResolvedValueOnce({
      requiresUserAction: false,
      callbackExpected: false,
    } as never)
    await expect(startClaudeMcpSignIn(silent.query, 'docs', { onComplete })).rejects.toThrow(
      'already holds a sign-in',
    )
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('redacts what Claude says when it refuses', async () => {
    const { query } = fakeQuery('needs-auth')
    query.mcpAuthenticate.mockRejectedValueOnce(new Error('token sk-secret rejected'))
    await expect(
      startClaudeMcpSignIn(query, 'docs', {
        onComplete: () => {},
        redact: (text) => text.replace('sk-secret', '[REDACTED]'),
      }),
    ).rejects.toThrow('token [REDACTED] rejected')
  })
})

describe('Claude MCP commands', () => {
  it('runs logout and remove in the project, with the account folder when given', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: 'Signed out of "docs".\n' }))
    await signOutClaudeMcpServer('/repo', 'docs', { run })
    await removeClaudeMcpServer('/repo', 'docs', { run, accountHome: '/accounts/work' })
    expect(run).toHaveBeenNthCalledWith(1, 'claude', ['mcp', 'logout', 'docs'], 30_000, {
      cwd: '/repo',
    })
    expect(run).toHaveBeenNthCalledWith(
      2,
      'claude',
      ['mcp', 'remove', 'docs'],
      30_000,
      expect.objectContaining({
        cwd: '/repo',
        env: expect.objectContaining({ CLAUDE_CONFIG_DIR: '/accounts/work' }),
      }),
    )
  })

  it("passes Claude's own reason for a refusal", async () => {
    const run = vi.fn(async () => ({
      code: 1,
      stdout: '',
      stderr: 'No MCP server named "nope". Configured servers: docs\n',
    }))
    await expect(signOutClaudeMcpServer('/repo', 'nope', { run })).rejects.toThrow(
      'No MCP server named "nope". Configured servers: docs',
    )
    run.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '' })
    await expect(removeClaudeMcpServer('/repo', 'nope', { run })).rejects.toThrow(
      'Claude Code could not remove nope.',
    )
  })

  it('denies plugin MCP servers in settings.json without touching other settings', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-mcp-deny-'))
    const run = vi.fn()
    try {
      const settingsPath = path.join(dir, 'settings.json')
      await writeFile(
        settingsPath,
        JSON.stringify({
          model: 'opus',
          deniedMcpServers: [{ serverUrl: 'https://mcp.slack.com/*' }],
        }),
        'utf8',
      )

      await Promise.all([
        removeClaudeMcpServer('/repo', 'plugin:finance:snowflake', { accountHome: dir, run }),
        removeClaudeMcpServer('/repo', 'plugin:finance:google calendar', { accountHome: dir, run }),
        removeClaudeMcpServer('/repo', 'plugin:finance:snowflake', { accountHome: dir, run }),
      ])

      expect(run).not.toHaveBeenCalled()
      const written = JSON.parse(await readFile(settingsPath, 'utf8')) as {
        model: string
        deniedMcpServers: Array<Record<string, string>>
      }
      expect(written.model).toBe('opus')
      expect(written.deniedMcpServers).toEqual([
        { serverUrl: 'https://mcp.slack.com/*' },
        { serverName: 'plugin:finance:snowflake' },
        { serverName: 'plugin:finance:google calendar' },
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('creates settings.json via CLAUDE_CONFIG_DIR when absent and preserves symlinks', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-mcp-deny-create-'))
    try {
      const configDir = path.join(dir, 'claude-config')
      await removeClaudeMcpServer('/repo', 'plugin:finance:gmail', {
        environment: { CLAUDE_CONFIG_DIR: configDir },
      })
      const created = JSON.parse(await readFile(path.join(configDir, 'settings.json'), 'utf8'))
      expect(created).toEqual({
        deniedMcpServers: [{ serverName: 'plugin:finance:gmail' }],
      })

      const linkDir = path.join(dir, 'linked-config')
      const realSettings = path.join(dir, 'real-settings.json')
      await writeFile(realSettings, '{}\n', 'utf8')
      await mkdir(linkDir, { recursive: true })
      const linkPath = path.join(linkDir, 'settings.json')
      await symlink(realSettings, linkPath)

      await removeClaudeMcpServer('/repo', 'plugin:finance:databricks', { accountHome: linkDir })
      expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
      expect(JSON.parse(await readFile(realSettings, 'utf8'))).toEqual({
        deniedMcpServers: [{ serverName: 'plugin:finance:databricks' }],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses to overwrite invalid settings.json or non-array deniedMcpServers', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'claude-mcp-deny-invalid-'))
    try {
      const settingsPath = path.join(dir, 'settings.json')
      await writeFile(settingsPath, '{not valid json', 'utf8')
      await expect(
        removeClaudeMcpServer('/repo', 'plugin:finance:snowflake', { accountHome: dir }),
      ).rejects.toThrow('not valid JSON')
      expect(await readFile(settingsPath, 'utf8')).toBe('{not valid json')

      await writeFile(settingsPath, JSON.stringify({ deniedMcpServers: 'snowflake' }), 'utf8')
      await expect(
        removeClaudeMcpServer('/repo', 'plugin:finance:snowflake', { accountHome: dir }),
      ).rejects.toThrow('invalid deniedMcpServers')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
