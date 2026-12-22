import { describe, expect, it, vi } from 'vitest'
import { CLAUDE_MCP_CAPABILITIES } from '@harness/adapter-claude-code/capabilities'
import type { McpServer, McpServerConfig, ProviderCommand } from '@harness/contracts'
import type { McpOAuthResult, McpOAuthStart } from './provider-controls.js'
import { Store } from './store.js'
import { FakeSession, harness, userMessage, turnStarted } from './orchestrator.test-support.js'

describe('MCP inventory', () => {
  it('reloads every matching session and waits for all results after a failure', async () => {
    const { orchestrator, sessions, store } = harness()
    try {
      await orchestrator.startThread('codex', '/repo')
      await orchestrator.startThread('codex', '/repo')
      await orchestrator.startThread('codex', '/other')
      const failure = new Error('first session reload failed')
      sessions[0]!.mcpReloadError = failure
      let release: () => void = () => {}
      sessions[1]!.mcpReloadBarrier = new Promise<void>((resolve) => (release = resolve))
      let settled = false
      const reload = orchestrator.reloadMcpServers('codex', '/repo')
      const rejected = expect(reload).rejects.toBe(failure)
      void reload.then(
        () => (settled = true),
        () => (settled = true),
      )
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(sessions.map((session) => session.mcpReloads.length)).toEqual([1, 1, 0])
      expect(settled).toBe(false)
      release()
      await rejected
    } finally {
      await orchestrator.disposeAll()
      store.close()
    }
  })

  describe('without a live reload', () => {
    const docs: McpServerConfig = {
      id: 'docs',
      enabled: true,
      transport: { type: 'stdio', command: 'docs-server' },
    }
    // Codex keeps a loaded thread's MCP layers, so its session offers no reload.
    const withoutReload = (session: FakeSession) =>
      Object.assign(session, { reloadMcpServers: undefined })

    it('resumes an idle chat with the changed servers', async () => {
      const { orchestrator, sessions, store, resumedOptions } = harness()
      try {
        const thread = await orchestrator.startThread('codex', '/repo')
        withoutReload(sessions[0]!)
        sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
        orchestrator.addMcpServer('codex', '/repo', docs)

        await orchestrator.reloadMcpServers('codex', '/repo')

        expect(sessions[0]!.disposed).toBe(true)
        expect(orchestrator.isRunning(thread.id)).toBe(false)
        await orchestrator.submitTurn(thread.id, 'use the docs server')
        expect(resumedOptions[0]).toMatchObject({ mcpServers: [docs] })
        expect(sessions[1]!.sent).toEqual(['use the docs server'])
      } finally {
        await orchestrator.disposeAll()
        store.close()
      }
    })

    it('replaces a working chat, including one on its first turn, after the turn ends', async () => {
      const { orchestrator, sessions, store } = harness()
      try {
        const thread = await orchestrator.startThread('codex', '/repo')
        withoutReload(sessions[0]!)
        sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))

        await orchestrator.reloadMcpServers('codex', '/repo')
        expect(sessions[0]!.disposed).toBe(false)
        expect(orchestrator.isTurnRunning(thread.id)).toBe(true)

        sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
        expect(sessions[0]!.disposed).toBe(true)
      } finally {
        await orchestrator.disposeAll()
        store.close()
      }
    })

    it('does not release a runtime that replaced the stale one', async () => {
      const { orchestrator, sessions, store } = harness()
      try {
        const thread = await orchestrator.startThread('codex', '/repo')
        withoutReload(sessions[0]!)
        sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))
        await orchestrator.reloadMcpServers('codex', '/repo')
        sessions[0]!.emitDisconnected()
        await orchestrator.submitTurn(thread.id, 'continue')

        sessions[1]!.emit({ type: 'turn.completed', turnId: 'turn-2', status: 'completed' })
        expect(sessions[1]!.disposed).toBe(false)
      } finally {
        await orchestrator.disposeAll()
        store.close()
      }
    })

    it('accepts the next save once no chat is running', async () => {
      const { orchestrator, sessions, store } = harness()
      try {
        await orchestrator.startThread('codex', '/repo')
        withoutReload(sessions[0]!)
        sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })
        await orchestrator.reloadMcpServers('codex', '/repo')
        expect(sessions[0]!.disposed).toBe(true)

        await expect(orchestrator.reloadMcpServers('codex', '/repo')).resolves.toBeUndefined()
      } finally {
        await orchestrator.disposeAll()
        store.close()
      }
    })

    it('signs in through a chat that already has the saved servers', async () => {
      const { orchestrator, sessions, store } = harness()
      try {
        const working = await orchestrator.startThread('codex', '/repo')
        withoutReload(sessions[0]!)
        sessions[0]!.emit(turnStarted(working.id, 'turn-1'))
        await orchestrator.reloadMcpServers('codex', '/repo')
        await orchestrator.startThread('codex', '/repo')

        await orchestrator.startMcpOAuth('codex', '/repo', 'docs')

        expect(sessions[0]!.mcpOAuthStarts).toEqual([])
        expect(sessions[1]!.mcpOAuthStarts).toEqual([expect.objectContaining({ serverId: 'docs' })])
      } finally {
        await orchestrator.disposeAll()
        store.close()
      }
    })

    it('says that a Temporary chat keeps its servers', async () => {
      const { orchestrator, sessions, store } = harness()
      try {
        const parent = await orchestrator.startThread('codex', '/repo')
        store.append(parent.id, userMessage('parent-prompt', 'Open a side chat.', 'parent-turn'))
        await orchestrator.startSideThread(parent.id)
        sessions.forEach(withoutReload)
        sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-0', status: 'completed' })

        await expect(orchestrator.reloadMcpServers('codex', '/repo')).rejects.toThrow(
          'Temporary chats keep the MCP servers they started with',
        )
        expect(sessions[0]!.disposed).toBe(true)
        expect(sessions[1]!.disposed).toBe(false)
      } finally {
        await orchestrator.disposeAll()
        store.close()
      }
    })
  })

  it('forwards live session MCP changes and ignores closed or deleted sessions', async () => {
    const { orchestrator, sessions, store, mcpChanges } = harness()
    try {
      const first = await orchestrator.startThread('codex', '/repo')
      const second = await orchestrator.startThread('codex', '/other')
      sessions[0]!.emitMcpChanged()
      expect(mcpChanges).toEqual([{ provider: 'codex', projectPath: '/repo' }])

      await orchestrator.close(first.id)
      sessions[0]!.emitMcpChanged()
      store.deleteThread(second.id)
      sessions[1]!.emitMcpChanged()
      expect(mcpChanges).toHaveLength(1)
    } finally {
      await orchestrator.disposeAll()
      store.close()
    }
  })

  it('validates Claude project MCP settings before saving additions or edits', async () => {
    const { orchestrator, sessions } = harness()
    const safe: McpServerConfig = {
      id: 'docs',
      enabled: true,
      transport: { type: 'http', url: 'https://example.com/mcp' },
    }
    try {
      expect(() =>
        orchestrator.addMcpServer('claude-code', '/repo', { id: 'hidden', enabled: false }),
      ).toThrow('cannot hide an inherited MCP server')
      expect(() =>
        orchestrator.addMcpServer('claude-code', '/repo', {
          id: 'custom',
          enabled: true,
          transport: { type: 'stdio', command: 'node', args: [], cwd: '/another-project' },
        }),
      ).toThrow('custom working directory')
      expect((await orchestrator.listMcpServers('claude-code', '/repo')).servers).toEqual([])
      orchestrator.addMcpServer('claude-code', '/repo', safe)
      const saved = await orchestrator.listMcpServers('claude-code', '/repo')
      expect(saved.servers.map(({ id }) => id)).toEqual(['docs'])
      expect(() =>
        orchestrator.updateMcpServer('claude-code', '/repo', { id: 'docs', enabled: false }),
      ).toThrow('cannot hide an inherited MCP server')
      expect((await orchestrator.listMcpServers('claude-code', '/repo')).servers).toEqual(
        saved.servers,
      )
      expect(sessions).toEqual([])
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it('refuses Grok MCP settings that its ACP launch cannot honor', async () => {
    const { orchestrator, sessions } = harness()
    try {
      expect(() =>
        orchestrator.addMcpServer('grok', '/repo', {
          id: 'custom',
          enabled: true,
          transport: { type: 'stdio', command: 'node', args: [], cwd: '/work/tools' },
        }),
      ).toThrow('custom working directory')
      expect(() =>
        orchestrator.addMcpServer('grok', '/repo', { id: 'hidden', enabled: false }),
      ).toThrow('cannot be hidden through ACP')
      expect((await orchestrator.listMcpServers('grok', '/repo')).servers).toEqual([])
      expect(sessions).toEqual([])
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it("reads Claude's servers for a project without a chat from a cached probe", async () => {
    const inherited: McpServer = {
      id: 'plugin:acme-docs:acme-docs',
      displayName: 'acme-docs',
      description: 'Plugin acme-docs',
      scope: 'global',
      enabled: true,
      auth: { status: 'not_required' },
      startup: { state: 'ready' },
      tools: [],
      resources: [],
      resourceTemplates: [],
    }
    let finish: (() => void) | undefined
    const discover = vi.fn(
      () =>
        new Promise<{ commands: ProviderCommand[]; servers: McpServer[] }>((resolve) => {
          finish = () =>
            resolve({
              commands: [{ name: 'context', description: 'Show context' }],
              servers: [inherited],
            })
        }),
    )
    const { orchestrator, sessions, mcpChanges, commandChanges } = harness(
      undefined,
      undefined,
      undefined,
      undefined,
      {
        'claude-code': {
          projectInventory: { mcpCapabilities: CLAUDE_MCP_CAPABILITIES, discover },
        },
      },
    )
    try {
      orchestrator.addMcpServer('claude-code', '/repo', {
        id: 'docs',
        enabled: true,
        transport: { type: 'http', url: 'https://example.com/mcp' },
      })
      await expect(orchestrator.listMcpServers('claude-code', '/repo')).resolves.toMatchObject({
        capabilities: { inventory: true, add: true, hideInherited: false },
        servers: [{ id: 'docs', scope: 'project' }],
        loading: true,
      })
      await expect(orchestrator.listCommands('claude-code', '/repo')).resolves.toEqual({
        commands: [],
        loading: true,
      })
      await vi.waitFor(() => expect(finish).toBeDefined())
      finish!()
      await vi.waitFor(() =>
        expect(mcpChanges).toEqual([{ provider: 'claude-code', projectPath: '/repo' }]),
      )
      expect(commandChanges).toEqual([{ provider: 'claude-code', projectPath: '/repo' }])

      const settled = await orchestrator.listMcpServers('claude-code', '/repo')
      expect(settled.loading).toBeUndefined()
      expect(settled.servers.map(({ id, scope }) => [id, scope])).toEqual([
        ['plugin:acme-docs:acme-docs', 'global'],
        ['docs', 'project'],
      ])
      await expect(orchestrator.listCommands('claude-code', '/repo')).resolves.toEqual({
        commands: [{ name: 'context', description: 'Show context' }],
        loading: false,
      })
      // One probe served every read, and no chat was started for it.
      expect(discover).toHaveBeenCalledOnce()
      expect(sessions).toEqual([])
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it("reads Claude's servers from a live chat in the project", async () => {
    const { orchestrator, sessions } = harness()
    await orchestrator.startThread('claude-code', '/repo')
    sessions[0]!.mcpServers = [
      {
        id: 'plugin:acme-docs:acme-docs',
        displayName: 'acme-docs',
        description: 'Plugin acme-docs',
        scope: 'global',
        enabled: true,
        auth: { status: 'not_required' },
        startup: { state: 'starting' },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ]
    sessions[0]!.mcpLoading = true

    await expect(orchestrator.listMcpServers('claude-code', '/repo')).resolves.toEqual({
      capabilities: {
        inventory: true,
        add: true,
        update: true,
        remove: true,
        reload: false,
        startOAuth: true,
        cancelOAuth: false,
        hideInherited: false,
        signOut: true,
        reconnect: true,
        removeInherited: true,
      },
      servers: sessions[0]!.mcpServers,
      loading: true,
    })
    // Another project has no Claude chat, so a probe starts for it.
    await expect(orchestrator.listMcpServers('claude-code', '/other')).resolves.toMatchObject({
      capabilities: { inventory: true },
      servers: [],
      loading: true,
    })
    await orchestrator.disposeAll()
  })

  it('does not show a server removed here as the agent’s own while a running chat still holds it', async () => {
    const { orchestrator, sessions } = harness()
    orchestrator.addMcpServer('claude-code', '/repo', {
      id: 'docs',
      enabled: true,
      transport: { type: 'stdio', command: 'node', args: ['docs.mjs'] },
    })
    await orchestrator.startThread('claude-code', '/repo')
    // The chat was started with it: it reports the server without an origin of its own,
    // as Claude Code reports the servers TasteCode passed it.
    const held: McpServer = {
      id: 'docs',
      scope: 'global',
      enabled: true,
      auth: { status: 'not_required' },
      startup: { state: 'ready' },
      tools: [],
      resources: [],
      resourceTemplates: [],
    }
    const own: McpServer = { ...held, id: 'github', origin: 'user' }
    sessions[0]!.mcpServers = [held, own]
    try {
      expect((await orchestrator.listMcpServers('claude-code', '/repo')).servers).toEqual([
        expect.objectContaining({ id: 'docs', scope: 'project' }),
        own,
      ])
      orchestrator.removeMcpServer('claude-code', '/repo', 'docs')
      // Running chats keep it until they resume, but it is no longer one of the user's.
      expect((await orchestrator.listMcpServers('claude-code', '/repo')).servers).toEqual([own])
      // Added again, it is listed again with the chat's live state.
      orchestrator.addMcpServer('claude-code', '/repo', {
        id: 'docs',
        enabled: true,
        transport: { type: 'stdio', command: 'node', args: ['docs.mjs'] },
      })
      expect((await orchestrator.listMcpServers('claude-code', '/repo')).servers).toEqual([
        expect.objectContaining({ id: 'docs', scope: 'project', startup: { state: 'ready' } }),
        own,
      ])
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it('reads live startup state from the project session', async () => {
    const { orchestrator, sessions } = harness()
    await orchestrator.startThread('codex', '/repo')
    sessions[0]!.mcpServers = [
      {
        id: 'docs',
        scope: 'global',
        enabled: true,
        auth: { status: 'not_required' },
        startup: { state: 'failed', message: 'program not found' },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ]

    await expect(orchestrator.listMcpServers('codex', '/repo')).resolves.toMatchObject({
      capabilities: { inventory: true },
      servers: [{ id: 'docs', startup: { state: 'failed' } }],
    })
    expect((await orchestrator.listMcpServers('codex', '/repo')).loading).toBeUndefined()
    sessions[0]!.mcpLoading = true
    await expect(orchestrator.listMcpServers('codex', '/repo')).resolves.toMatchObject({
      loading: true,
    })
  })

  it('routes live MCP operations to the exact active project runtime', async () => {
    const { orchestrator, sessions } = harness()
    await orchestrator.startThread('codex', '/other')
    const target = await orchestrator.startThread('codex', '/repo')
    sessions[0]!.mcpServers = [
      {
        id: 'other-server',
        scope: 'global',
        enabled: true,
        auth: { status: 'not_required' },
        startup: { state: 'ready' },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ]
    sessions[1]!.mcpServers = [
      {
        id: 'target-server',
        scope: 'global',
        enabled: true,
        auth: { status: 'not_required' },
        startup: { state: 'ready' },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ]

    await expect(orchestrator.listMcpServers('codex', '/repo')).resolves.toMatchObject({
      servers: [{ id: 'target-server' }],
    })
    await orchestrator.reloadMcpServers('codex', '/repo')
    await expect(orchestrator.startMcpOAuth('codex', '/repo', 'target-server')).resolves.toEqual({
      loginId: 'login-target-server',
      authUrl: 'https://example.com/target-server',
    })

    expect(sessions[0]!.mcpReloads).toEqual([])
    expect(sessions[0]!.mcpOAuthStarts).toEqual([])
    expect(sessions[1]!.mcpReloads).toEqual([{ threadId: target.id, servers: [], credentials: {} }])
    expect(sessions[1]!.mcpOAuthStarts).toEqual([
      { serverId: 'target-server', threadId: target.id },
    ])
    sessions[1]!.emitMcpOAuth({
      serverId: 'target-server',
      loginId: 'login-target-server',
      success: true,
      error: null,
    })
    await orchestrator.disposeAll()
  })

  describe('actions on inherited servers', () => {
    it("signs out through a project chat and reconnects the project's other chats", async () => {
      const { orchestrator, sessions, mcpChanges } = harness()
      try {
        const first = await orchestrator.startThread('claude-code', '/repo')
        const second = await orchestrator.startThread('claude-code', '/repo')
        await orchestrator.startThread('claude-code', '/other')

        await orchestrator.signOutMcpServer('claude-code', '/repo', 'docs')

        expect(sessions[0]!.mcpSignOuts).toEqual([{ serverId: 'docs', threadId: first.id }])
        expect(sessions[0]!.mcpReconnects).toEqual([])
        expect(sessions[1]!.mcpSignOuts).toEqual([])
        expect(sessions[1]!.mcpReconnects).toEqual([{ serverId: 'docs', threadId: second.id }])
        expect(sessions[2]!.mcpReconnects).toEqual([])
        expect(mcpChanges).toEqual([{ provider: 'claude-code', projectPath: '/repo' }])
      } finally {
        await orchestrator.disposeAll()
      }
    })

    it('hands an open chat a server name that starts with a dash as a name', async () => {
      const { orchestrator, sessions } = harness()
      try {
        // A hand-written .mcp.json or config.toml may name a server this way.
        const first = await orchestrator.startThread('claude-code', '/repo')
        const second = await orchestrator.startThread('claude-code', '/repo')

        await orchestrator.signOutMcpServer('claude-code', '/repo', '-docs')
        await orchestrator.reconnectMcpServer('claude-code', '/repo', '-docs')

        expect(sessions[0]!.mcpSignOuts).toEqual([{ serverId: '-docs', threadId: first.id }])
        expect(sessions[1]!.mcpReconnects).toEqual([
          { serverId: '-docs', threadId: second.id },
          { serverId: '-docs', threadId: second.id },
        ])
      } finally {
        await orchestrator.disposeAll()
      }
    })

    it("signs out and removes with the provider's own tool when no chat runs", async () => {
      const signOutMcpServer = vi.fn(async () => {})
      const removeInheritedMcpServer = vi.fn(async () => {})
      const { orchestrator, sessions, mcpChanges, store } = harness(
        undefined,
        undefined,
        undefined,
        undefined,
        { 'claude-code': { signOutMcpServer, removeInheritedMcpServer } },
      )
      store.addProject('/repo')
      try {
        await orchestrator.signOutMcpServer('claude-code', '/repo', 'docs')
        await orchestrator.removeInheritedMcpServer('claude-code', '/repo', 'docs')

        expect(signOutMcpServer).toHaveBeenCalledWith('/repo', 'docs')
        expect(removeInheritedMcpServer).toHaveBeenCalledWith('/repo', 'docs')
        expect(sessions).toEqual([])
        expect(mcpChanges).toEqual([
          { provider: 'claude-code', projectPath: '/repo' },
          { provider: 'claude-code', projectPath: '/repo' },
        ])
      } finally {
        await orchestrator.disposeAll()
      }
    })

    it('reconnects every chat of the project and reports a refusal', async () => {
      const { orchestrator, sessions, mcpChanges } = harness()
      try {
        const first = await orchestrator.startThread('claude-code', '/repo')
        await orchestrator.startThread('claude-code', '/repo')
        sessions[1]!.mcpReconnectError = new Error('server refused the connection')

        await expect(
          orchestrator.reconnectMcpServer('claude-code', '/repo', 'docs'),
        ).rejects.toThrow('server refused the connection')
        expect(sessions[0]!.mcpReconnects).toEqual([{ serverId: 'docs', threadId: first.id }])
        expect(sessions[1]!.mcpReconnects).toHaveLength(1)
        expect(mcpChanges).toEqual([{ provider: 'claude-code', projectPath: '/repo' }])
      } finally {
        await orchestrator.disposeAll()
      }
    })

    it('signs in without a chat through the provider and refreshes the project when it ends', async () => {
      let complete: ((result: McpOAuthResult) => void) | undefined
      const startMcpOAuth = vi.fn<McpOAuthStart>(async (_projectPath, _serverId, _launch, done) => {
        complete = done
        return {
          loginId: 'login-1',
          authUrl: 'https://auth.example.test/authorize',
          cancel: async () => {},
        }
      })
      const { orchestrator, mcpChanges } = harness(undefined, undefined, undefined, undefined, {
        'claude-code': { startMcpOAuth },
      })
      try {
        await expect(orchestrator.startMcpOAuth('claude-code', '/repo', 'docs')).resolves.toEqual({
          loginId: 'login-1',
          authUrl: 'https://auth.example.test/authorize',
        })
        expect(startMcpOAuth).toHaveBeenCalledWith('/repo', 'docs', {}, expect.any(Function))
        expect(mcpChanges).toEqual([])

        complete!({ serverId: 'docs', loginId: 'login-1', success: true, error: null })
        await vi.waitFor(() =>
          expect(mcpChanges).toEqual([{ provider: 'claude-code', projectPath: '/repo' }]),
        )
      } finally {
        await orchestrator.disposeAll()
      }
    })

    it("reloads Codex's chats after removing a server from its own settings", async () => {
      const removeInheritedMcpServer = vi.fn(async () => {})
      const { orchestrator, sessions, mcpChanges } = harness(
        undefined,
        undefined,
        undefined,
        undefined,
        { codex: { removeInheritedMcpServer } },
      )
      try {
        const thread = await orchestrator.startThread('codex', '/repo')

        await orchestrator.removeInheritedMcpServer('codex', '/repo', 'docs')

        expect(removeInheritedMcpServer).toHaveBeenCalledWith('/repo', 'docs')
        expect(sessions[0]!.mcpReloads).toEqual([
          { threadId: thread.id, servers: [], credentials: {} },
        ])
        expect(mcpChanges).toEqual([{ provider: 'codex', projectPath: '/repo' }])
      } finally {
        await orchestrator.disposeAll()
      }
    })

    it("passes a provider's MCP command only a server name and a project's folder", async () => {
      const signOutMcpServer = vi.fn(async () => {})
      const removeInheritedMcpServer = vi.fn(async () => {})
      const { orchestrator, store } = harness(undefined, undefined, undefined, undefined, {
        codex: { signOutMcpServer, removeInheritedMcpServer },
        'claude-code': { signOutMcpServer, removeInheritedMcpServer },
      })
      store.addProject('/repo')
      try {
        // Read as an option of `codex mcp logout` / `claude mcp remove`, not as a name.
        for (const provider of ['codex', 'claude-code'] as const) {
          await expect(orchestrator.signOutMcpServer(provider, '/repo', '--help')).rejects.toThrow(
            'is not an MCP server name',
          )
          await expect(
            orchestrator.removeInheritedMcpServer(provider, '/repo', '-s'),
          ).rejects.toThrow('is not an MCP server name')
          // The command runs in this folder; one that is no project is refused.
          await expect(orchestrator.signOutMcpServer(provider, '/gone', 'docs')).rejects.toThrow(
            'project is not registered',
          )
          await expect(
            orchestrator.removeInheritedMcpServer(provider, '/gone', 'docs'),
          ).rejects.toThrow('project is not registered')
        }
        expect(signOutMcpServer).not.toHaveBeenCalled()
        expect(removeInheritedMcpServer).not.toHaveBeenCalled()

        // A name with a dash inside is an ordinary name.
        await orchestrator.signOutMcpServer('codex', '/repo', 'my-docs')
        expect(signOutMcpServer).toHaveBeenCalledWith('/repo', 'my-docs')
      } finally {
        await orchestrator.disposeAll()
      }
    })

    it('refuses a provider without the action', async () => {
      const { orchestrator } = harness()
      try {
        await expect(
          orchestrator.removeInheritedMcpServer('grok', '/repo', 'docs'),
        ).rejects.toThrow('cannot remove an MCP server from its own settings')
        await expect(orchestrator.signOutMcpServer('grok', '/repo', 'docs')).rejects.toThrow(
          'cannot sign out of an MCP server',
        )
      } finally {
        await orchestrator.disposeAll()
      }
    })
  })

  it('removes an evicted runtime from the project MCP index', async () => {
    const { orchestrator, sessions } = harness(undefined, new Store(':memory:'), 1)
    const older = await orchestrator.startThread('codex', '/repo')
    const recent = await orchestrator.startThread('codex', '/repo')
    sessions[0]!.mcpServers = [
      {
        id: 'stale-server',
        scope: 'global',
        enabled: true,
        auth: { status: 'not_required' },
        startup: { state: 'ready' },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ]
    sessions[1]!.mcpServers = [
      {
        id: 'live-server',
        scope: 'global',
        enabled: true,
        auth: { status: 'not_required' },
        startup: { state: 'ready' },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ]

    sessions[0]!.emit({ type: 'turn.completed', turnId: 'older-turn', status: 'completed' })
    sessions[1]!.emit({ type: 'turn.completed', turnId: 'recent-turn', status: 'completed' })

    expect(sessions[0]!.disposed).toBe(true)
    expect(orchestrator.isRunning(older.id)).toBe(false)
    expect(orchestrator.isRunning(recent.id)).toBe(true)
    await expect(orchestrator.listMcpServers('codex', '/repo')).resolves.toMatchObject({
      servers: [{ id: 'live-server' }],
    })
    await orchestrator.reloadMcpServers('codex', '/repo')
    expect(sessions[0]!.mcpReloads).toEqual([])
    expect(sessions[1]!.mcpReloads).toEqual([{ threadId: recent.id, servers: [], credentials: {} }])
    await orchestrator.disposeAll()
  })

  it('applies project overrides and resolves only their credential references', async () => {
    const { orchestrator, startedOptions } = harness()
    orchestrator.addMcpServer('codex', '/repo', {
      id: 'docs',
      enabled: true,
      transport: {
        type: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: { source: 'credential', credentialRef: 'mcp/docs/auth' } },
      },
    })

    await orchestrator.startThread('codex', '/repo')

    expect(startedOptions[0]).toMatchObject({
      mcpServers: [{ id: 'docs', enabled: true }],
      mcpCredentials: { 'mcp/docs/auth': 'secret:mcp/docs/auth' },
    })
    await expect(orchestrator.listMcpServers('codex', '/repo')).resolves.toMatchObject({
      capabilities: { add: true, reload: true, startOAuth: true, cancelOAuth: false },
      servers: [{ id: 'docs', scope: 'project', enabled: true }],
    })
  })

  it('manages Grok project servers and passes them into new sessions', async () => {
    const { orchestrator, startedOptions } = harness()
    orchestrator.addMcpServer('grok', '/repo', {
      id: 'test-tools',
      enabled: true,
      displayName: 'Test tools',
      transport: { type: 'stdio', command: 'node', args: ['test-mcp.js'] },
    })

    // Grok's own servers come from its project probe; inherited ones cannot be hidden.
    await expect(orchestrator.listMcpServers('grok', '/repo')).resolves.toMatchObject({
      capabilities: {
        inventory: true,
        add: true,
        update: true,
        remove: true,
        reload: false,
        hideInherited: false,
      },
      servers: [
        {
          id: 'test-tools',
          displayName: 'Test tools',
          scope: 'project',
          enabled: true,
        },
      ],
    })

    await orchestrator.startThread('grok', '/repo')
    expect(startedOptions[0]).toMatchObject({
      mcpServers: [{ id: 'test-tools', enabled: true }],
    })
  })

  it('passes a service inventory and its loading state through with project overrides', async () => {
    const listMcpServers = vi.fn(async () => ({
      capabilities: {
        inventory: true,
        add: true,
        update: true,
        remove: true,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
        hideInherited: false,
      },
      servers: [],
      loading: true,
    }))
    const { orchestrator } = harness(undefined, undefined, undefined, undefined, {
      'claude-code': { listMcpServers },
    })
    orchestrator.addMcpServer('claude-code', '/repo', {
      id: 'docs',
      enabled: true,
      transport: { type: 'http', url: 'https://example.com/mcp' },
    })

    await expect(orchestrator.listMcpServers('claude-code', '/repo')).resolves.toMatchObject({
      capabilities: { inventory: true, hideInherited: false },
      servers: [{ id: 'docs', scope: 'project' }],
      loading: true,
    })
    expect(listMcpServers).toHaveBeenCalledWith('/repo', expect.anything())
  })
})
