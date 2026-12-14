import { ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { McpServerConfig } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { CursorAdapter } from './adapter.js'
import { validateCursorMcpServer } from './mcp.js'

class FakeChild extends ChildProcess {
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdin = new PassThrough()
  override stdio: [PassThrough, PassThrough, PassThrough, null, null] = [
    this.stdin,
    this.stdout,
    this.stderr,
    null,
    null,
  ]
  override kill(): boolean {
    setImmediate(() => {
      this.stdout.end()
      this.stderr.end()
      this.emit('exit', 0, null)
      this.emit('close', 0)
    })
    return true
  }
}

describe('Cursor managed MCP plugin', () => {
  it('rejects project hide overrides', () => {
    expect(() =>
      validateCursorMcpServer({ id: 'docs', enabled: false } as McpServerConfig),
    ).toThrow('cannot be hidden through Cursor')
  })

  it('passes --plugin-dir and --approve-mcps with credentials only in env and cleans up on dispose', async () => {
    const secret = 'Bearer cursor-secret-token'
    const stdioSecret = 'stdio-api-key-secret'
    const servers: McpServerConfig[] = [
      {
        id: 'tastecode',
        enabled: true,
        transport: {
          type: 'http',
          url: 'http://127.0.0.1:4123/agents/xyz',
          headers: { Authorization: { source: 'credential', credentialRef: 'tc' } },
        },
      },
      {
        id: 'local',
        enabled: true,
        transport: {
          type: 'stdio',
          command: 'npx',
          args: ['my-mcp'],
          environment: {
            MODE: { source: 'literal', value: 'test' },
            API_KEY: { source: 'credential', credentialRef: 'api' },
          },
        },
      },
    ]

    let capturedArgs: string[] = []
    let capturedEnv: Record<string, string | undefined> | undefined
    const child = new FakeChild()
    const adapter = new CursorAdapter({
      spawn: ((_cmd: string, args: string[], options?: { env?: Record<string, string> }) => {
        capturedArgs = args
        capturedEnv = options?.env
        return child
      }) as never,
      mcpServers: servers,
      mcpCredentials: { tc: secret, api: stdioSecret },
    })

    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'hello')

    const pluginIdx = capturedArgs.indexOf('--plugin-dir')
    expect(pluginIdx).toBeGreaterThan(-1)
    expect(capturedArgs).toContain('--approve-mcps')
    expect(capturedArgs.join(' ')).not.toContain(secret)
    expect(capturedArgs.join(' ')).not.toContain(stdioSecret)

    const pluginDir = capturedArgs[pluginIdx + 1]!
    expect(existsSync(path.join(pluginDir, '.cursor-plugin', 'plugin.json'))).toBe(true)
    const mcpJsonText = readFileSync(path.join(pluginDir, '.mcp.json'), 'utf8')
    expect(mcpJsonText).not.toContain(secret)
    expect(mcpJsonText).not.toContain(stdioSecret)

    const parsed = JSON.parse(mcpJsonText) as {
      mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>
    }
    expect(parsed.mcpServers['tastecode']?.command).toBe(process.execPath)
    expect(parsed.mcpServers['local']).toMatchObject({ command: 'npx', args: ['my-mcp'] })

    // What the server process gets: cursor-agent passes a stdio server only
    // its configured `env` (plus PATH, TEMP and the like), resolving
    // `${env:NAME}` from its own environment. Values that are only in
    // cursor-agent's environment are lost.
    const serverEnv = (id: string) =>
      Object.fromEntries(
        Object.entries(parsed.mcpServers[id]?.env ?? {}).map(([name, value]) => [
          name,
          value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, ref: string) => {
            const resolved = capturedEnv?.[ref]
            if (resolved === undefined) throw new Error(`unresolved reference ${ref}`)
            return resolved
          }),
        ]),
      )
    const bridge = serverEnv('tastecode')
    expect(bridge['ELECTRON_RUN_AS_NODE']).toBe('1')
    expect(Object.values(bridge)).toEqual(
      expect.arrayContaining([
        'http://127.0.0.1:4123/agents/xyz',
        JSON.stringify({ Authorization: secret }),
      ]),
    )
    expect(serverEnv('local')).toEqual({ MODE: 'test', API_KEY: stdioSecret })

    await adapter.dispose()
    expect(existsSync(pluginDir)).toBe(false)
  })

  it('keeps two servers that use the same variable name for different credentials apart', async () => {
    const servers: McpServerConfig[] = ['one', 'two'].map((id) => ({
      id,
      enabled: true,
      transport: {
        type: 'stdio',
        command: 'npx',
        args: [id],
        environment: { API_KEY: { source: 'credential', credentialRef: id } },
      },
    }))
    let capturedArgs: string[] = []
    let capturedEnv: Record<string, string | undefined> | undefined
    const adapter = new CursorAdapter({
      spawn: ((_cmd: string, args: string[], options?: { env?: Record<string, string> }) => {
        capturedArgs = args
        capturedEnv = options?.env
        return new FakeChild()
      }) as never,
      mcpServers: servers,
      mcpCredentials: { one: 'secret-one', two: 'secret-two' },
    })
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'hello')
    const pluginDir = capturedArgs[capturedArgs.indexOf('--plugin-dir') + 1]!
    const parsed = JSON.parse(readFileSync(path.join(pluginDir, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { env: Record<string, string> }>
    }
    const resolve = (id: string) =>
      capturedEnv?.[/^\$\{env:([A-Za-z0-9_]+)\}$/.exec(parsed.mcpServers[id]!.env['API_KEY']!)![1]!]
    expect(resolve('one')).toBe('secret-one')
    expect(resolve('two')).toBe('secret-two')
    await adapter.dispose()
  })
})
