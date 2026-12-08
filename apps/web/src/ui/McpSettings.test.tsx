// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Transport } from '../../../ui/src/engine/lib/transport.js'
import { cachedInventory, loadInventory } from './composer-inventory.js'
import { McpSettings } from './McpSettings.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function client(request: (method: string, params: unknown) => Promise<unknown>): Transport {
  return {
    state: 'open',
    request: vi.fn(request),
    on: vi.fn(() => () => {}),
    onState: vi.fn(() => () => {}),
  } as unknown as Transport
}

/** Opens a row's actions menu and picks one of its actions. */
function chooseAction(server: string, action: string): void {
  fireEvent.click(screen.getByRole('button', { name: `${server} actions` }))
  fireEvent.click(screen.getByRole('menuitem', { name: action }))
}

describe('MCP settings', () => {
  it('offers project setup without inherited controls when live inventory is unavailable', async () => {
    const transport = client(async () => ({
      capabilities: {
        inventory: false,
        add: true,
        update: true,
        remove: true,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
      },
      servers: [
        {
          id: 'docs',
          scope: 'project',
          enabled: true,
          transport: { type: 'http', url: 'https://docs.example.test/mcp' },
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
      ],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="claude-code"
        providerName="Claude Code"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    expect(await screen.findByRole('button', { name: 'Add server' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'docs actions' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Remove'])
    expect(screen.queryByRole('button', { name: 'Hide server by ID' })).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByText('Changes apply when you start or resume a session.')).toBeTruthy()
  })

  it('keeps the session note off an empty project list', async () => {
    const transport = client(async () => ({
      capabilities: { inventory: false, add: true, reload: false },
      servers: [],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="claude-code"
        providerName="Claude Code"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    expect(await screen.findByText('No MCP servers have been added to this project.')).toBeTruthy()
    expect(screen.queryByText('Changes apply when you start or resume a session.')).toBeNull()
  })

  it('hides an inherited server by ID without inventing transport or changing global settings', async () => {
    const requests: unknown[] = []
    const transport = client(async (method, params) => {
      if (method === 'mcp.list')
        return {
          capabilities: {
            inventory: true,
            add: true,
            update: true,
            remove: true,
            reload: false,
            startOAuth: false,
            cancelOAuth: false,
          },
          servers: [],
        }
      if (method === 'mcp.add') {
        requests.push(params)
        return {}
      }
      throw new Error(`unexpected ${method}`)
    })
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Hide server by ID' }))
    const field = screen.getByLabelText('Server ID')
    expect(document.activeElement).toBe(field)
    expect(screen.queryByLabelText('Transport JSON')).toBeNull()
    fireEvent.change(field, { target: { value: ' inherited-docs ' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Hide inherited MCP server' }))
    await screen.findByText('Server hidden for this project.')
    expect(requests).toEqual([
      {
        provider: 'codex',
        projectPath: '/work/project',
        server: { id: 'inherited-docs', enabled: false },
      },
    ])
    expect(screen.getByText('Changes apply when you start or resume a session.')).toBeTruthy()
  })

  it('cancels a hide form with Escape and restores keyboard focus', async () => {
    const transport = client(async () => ({
      capabilities: { inventory: true, add: true },
      servers: [],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="grok"
        providerName="Grok"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    const action = await screen.findByRole('button', { name: 'Hide server by ID' })
    act(() => action.focus())
    fireEvent.click(action)
    fireEvent.keyDown(screen.getByLabelText('Server ID'), { key: 'Escape' })
    expect(screen.queryByRole('form')).toBeNull()
    expect(document.activeElement).toBe(action)
  })

  it('keeps the form open when Escape cancels an IME composition', async () => {
    const transport = client(async () => ({
      capabilities: { inventory: true, add: true },
      servers: [],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }))
    fireEvent.keyDown(screen.getByLabelText('Server ID'), { key: 'Escape', isComposing: true })
    expect(screen.getByRole('form')).toBeTruthy()
  })

  it('returns focus to the last action when switching between editor modes', async () => {
    const transport = client(async () => ({
      capabilities: { inventory: true, add: true },
      servers: [],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    const hide = await screen.findByRole('button', { name: 'Hide server by ID' })
    const add = screen.getByRole('button', { name: 'Add server' })
    fireEvent.click(hide)
    act(() => add.focus())
    fireEvent.click(add)
    fireEvent.keyDown(screen.getByLabelText('Server ID'), { key: 'Escape' })
    expect(document.activeElement).toBe(add)
  })
  it('says where to sign in when the provider cannot start MCP sign-in', async () => {
    const transport = client(async (method) => {
      if (method !== 'mcp.list') throw new Error(`unexpected ${method}`)
      return {
        capabilities: {
          inventory: true,
          add: true,
          update: true,
          remove: true,
          reload: false,
          startOAuth: false,
          cancelOAuth: false,
        },
        servers: [
          {
            id: 'docs',
            scope: 'project',
            enabled: true,
            auth: { status: 'sign_in_required', method: 'oauth' },
            startup: { state: 'ready' },
            tools: [],
            resources: [],
            resourceTemplates: [],
          },
        ],
      }
    })
    render(
      <McpSettings
        transport={transport}
        provider="grok"
        providerName="Grok"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    expect(await screen.findByText(/Sign in through Grok itself/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  })
  it('shows live inventory, failures, tools, and starts OAuth', async () => {
    const transport = client(async (method) => {
      if (method === 'mcp.list') {
        return {
          capabilities: {
            inventory: true,
            add: true,
            update: true,
            remove: true,
            reload: true,
            startOAuth: true,
            cancelOAuth: false,
          },
          servers: [
            {
              id: 'docs',
              displayName: 'Developer Docs',
              scope: 'project',
              enabled: true,
              auth: { status: 'sign_in_required', method: 'oauth' },
              startup: { state: 'failed', message: 'OAuth token expired' },
              tools: [
                {
                  name: 'search_docs',
                  description: 'Search official docs.',
                  inputSchema: { type: 'object' },
                },
              ],
              resources: [],
              resourceTemplates: [],
            },
          ],
        }
      }
      if (method === 'mcp.startOAuth') {
        return { loginId: 'login-1', authUrl: 'https://auth.example.test/' }
      }
      throw new Error(`unexpected ${method}`)
    })
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('Developer Docs')).toBeTruthy()
    expect(screen.getByText('Codex · Project')).toBeTruthy()
    // A failed start reads on the row itself: its state, its leader and the reason under it.
    const row = screen.getByText('Developer Docs').closest<HTMLElement>('.set-entity')
    expect(row?.dataset['tone']).toBe('error')
    expect(row?.querySelector('.set-entity__status')?.textContent).toBe('Failed')
    expect(screen.queryByText('Available in Project')).toBeNull()
    expect(screen.getByText('OAuth token expired')).toBeTruthy()
    fireEvent.click(screen.getByText(/1 tools/))
    expect(screen.getByText('search_docs')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => {
      expect(transport.request).toHaveBeenCalledWith('mcp.startOAuth', {
        provider: 'codex',
        projectPath: '/work/project',
        serverId: 'docs',
      })
      expect(open).toHaveBeenCalledWith(
        'https://auth.example.test/',
        '_blank',
        'noopener,noreferrer',
      )
    })
  })

  it('keeps rendering when a legacy live server has no auth or startup status', async () => {
    const transport = client(async () => ({
      capabilities: {
        inventory: true,
        add: false,
        update: false,
        remove: false,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
      },
      servers: [
        {
          id: 'legacy-server',
          scope: 'project',
          enabled: true,
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
      ],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('legacy-server')).toBeTruthy()
    expect(screen.getByText('Status unavailable')).toBeTruthy()
  })

  it('lists servers the provider already loads apart from the empty project list', async () => {
    const requests: Array<[string, unknown]> = []
    const transport = client(async (method, params) => {
      if (method === 'mcp.list')
        return {
          capabilities: {
            inventory: true,
            add: true,
            update: true,
            remove: true,
            reload: false,
            startOAuth: false,
            cancelOAuth: false,
          },
          servers: [
            {
              id: 'design-taste',
              description: 'Reference library for design work.',
              scope: 'global',
              enabled: true,
              auth: { status: 'not_required' },
              startup: { state: 'ready' },
              tools: [],
              resources: [],
              resourceTemplates: [],
            },
          ],
        }
      requests.push([method, params])
      return {}
    })
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('No MCP servers have been added to this project.')).toBeTruthy()
    const inherited = screen.getByRole('region', { name: 'From Codex settings' })
    expect(inherited.textContent).toContain('design-taste')
    expect(inherited.textContent).toContain('Reference library for design work.')
    expect(inherited.textContent).not.toContain('global')
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add server' })).toBeTruthy()

    fireEvent.click(screen.getByRole('switch', { name: 'Disable design-taste for this project' }))
    await screen.findByText('Server disabled for this project.')
    expect(requests).toEqual([
      [
        'mcp.add',
        {
          provider: 'codex',
          projectPath: '/work/project',
          server: { id: 'design-taste', enabled: false },
        },
      ],
    ])
  })

  it('offers no hide controls when the provider declares inherited servers read-only', async () => {
    const transport = client(async () => ({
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
      servers: [
        {
          id: 'design-taste',
          scope: 'global',
          enabled: true,
          startup: { state: 'ready' },
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
      ],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="claude-code"
        providerName="Claude Code"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    const inherited = await screen.findByRole('region', { name: 'From Claude Code settings' })
    expect(inherited.textContent).toContain('Change them in Claude Code.')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Hide server by ID' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add server' })).toBeTruthy()
    // The controls box stays empty, so settings-system.css collapses it.
    expect(inherited.querySelector('.set-entity__actions:not(:empty)')).toBeNull()
  })

  it('says it is still checking while the provider collects its servers', async () => {
    const inventory = (loading: boolean) => ({
      capabilities: {
        inventory: true,
        add: true,
        update: true,
        remove: true,
        reload: true,
        startOAuth: true,
        cancelOAuth: false,
      },
      servers: [
        {
          id: 'docs',
          scope: 'global',
          enabled: true,
          startup: loading ? { state: 'starting' } : { state: 'ready' },
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
      ],
      ...(loading ? { loading: true } : {}),
    })
    let loading = true
    let changed: ((event: { provider: string; projectPath: string }) => void) | undefined
    const transport = {
      ...client(async () => inventory(loading)),
      on: vi.fn((channel: string, listener: typeof changed) => {
        if (channel === 'mcp.changed') changed = listener
        return () => {}
      }),
    } as unknown as Transport
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('Checking Codex MCP servers…')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'From Codex settings' }).textContent).toContain(
      'Starting…',
    )
    // The project's own list is final, so the page keeps its shape when the provider answers.
    expect(screen.getByText('No MCP servers have been added to this project.')).toBeTruthy()

    loading = false
    act(() => changed?.({ provider: 'codex', projectPath: '/work/project' }))
    await waitFor(() => expect(screen.queryByText('Checking Codex MCP servers…')).toBeNull())
    expect(screen.getByRole('region', { name: 'From Codex settings' }).textContent).toContain(
      'Ready',
    )
  })

  it('shows loading rows instead of an empty list while nothing is reported yet', async () => {
    const transport = client(async () => ({
      capabilities: { inventory: true, add: true },
      servers: [],
      loading: true,
    }))
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('Loading MCP servers…')).toBeTruthy()
    expect(screen.queryByText('Checking Codex MCP servers…')).toBeNull()
    expect(screen.queryByText(/No MCP servers have been added/)).toBeNull()
  })

  it('renders a server tool list only after its details open', async () => {
    const transport = client(async () => ({
      capabilities: { inventory: true, add: false },
      servers: [
        {
          id: 'apps',
          scope: 'global',
          enabled: true,
          startup: { state: 'ready' },
          tools: Array.from({ length: 200 }, (_, index) => ({
            name: `tool_${index}`,
            inputSchema: { type: 'object' },
          })),
          resources: [],
          resourceTemplates: [],
        },
      ],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    const summary = await screen.findByText(/200 tools/)
    expect(document.querySelectorAll('.mcp-row__details li')).toHaveLength(0)
    const details = summary.closest('details')!
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(await screen.findByText('tool_199')).toBeTruthy()
    expect(document.querySelectorAll('.mcp-row__details li')).toHaveLength(200)
  })

  it('offers no per-project switch for inherited servers without live inventory', async () => {
    const transport = client(async () => ({
      capabilities: {
        inventory: false,
        add: true,
        update: true,
        remove: true,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
      },
      servers: [
        {
          id: 'inherited-docs',
          scope: 'global',
          enabled: true,
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
      ],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="grok"
        providerName="Grok"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    const inherited = await screen.findByRole('region', { name: 'From Grok settings' })
    expect(inherited.textContent).toContain('Change them in Grok.')
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('shows no controls for unsupported providers', async () => {
    const transport = client(async () => ({
      capabilities: {
        inventory: false,
        add: false,
        update: false,
        remove: false,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
      },
      servers: [],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="claude-code"
        providerName="Claude Code"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(
      await screen.findByText(
        'Servers from Claude Code’s own settings are loaded in chats but can’t be listed here.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('No MCP servers have been added to this project.')).toBeTruthy()
    expect(screen.getByText('Claude Code · Project')).toBeTruthy()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('switches providers before adding a project server', async () => {
    const transport = client(async (method, params) => {
      if (method === 'mcp.list') {
        const provider = (params as { provider: string }).provider
        return {
          capabilities: {
            inventory: provider === 'codex',
            add: true,
            update: true,
            remove: true,
            reload: provider === 'codex',
            startOAuth: provider === 'codex',
            cancelOAuth: false,
          },
          servers: [],
        }
      }
      if (method === 'mcp.add') return {}
      if (method === 'mcp.reload') return {}
      throw new Error(`unexpected ${method}`)
    })
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        providers={[
          { provider: 'codex', providerName: 'Codex' },
          { provider: 'grok', providerName: 'Grok' },
        ]}
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    const picker = await screen.findByRole('combobox', { name: 'MCP provider' })
    expect(picker.textContent).toContain('Codex')
    fireEvent.click(picker)
    fireEvent.click(await screen.findByRole('option', { name: 'Grok' }))

    expect(
      await screen.findByText(
        'Servers from Grok’s own settings are loaded in chats but can’t be listed here.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('Grok · Project')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Server ID' }), {
      target: { value: 'test-tools' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }))

    await waitFor(() =>
      expect(transport.request).toHaveBeenCalledWith('mcp.add', {
        provider: 'grok',
        projectPath: '/work/project',
        server: {
          id: 'test-tools',
          enabled: true,
          transport: { type: 'http', url: 'https://example.com/mcp' },
        },
      }),
    )
    expect(transport.request).not.toHaveBeenCalledWith(
      'mcp.reload',
      expect.objectContaining({ provider: 'grok' }),
    )
  })

  it('reports inventory separately when configuration remains available', async () => {
    const transport = client(async () => ({
      capabilities: {
        inventory: false,
        add: true,
        update: true,
        remove: true,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
      },
      servers: [],
    }))
    render(
      <McpSettings
        transport={transport}
        provider="opencode"
        providerName="OpenCode"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(
      await screen.findByText(
        'Servers from OpenCode’s own settings are loaded in chats but can’t be listed here.',
      ),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add server' })).toBeTruthy()
  })

  it('replaces the loading state with a retryable error', async () => {
    const transport = client(async () => {
      throw new Error('Codex did not respond')
    })
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect((await screen.findByRole('alert')).textContent).toContain('Codex did not respond')
    expect(screen.getByText('Codex · Project')).toBeTruthy()
    expect(screen.queryByText('Loading MCP servers…')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(transport.request).toHaveBeenCalledTimes(2))
  })

  it('recovers inventory after the connection reopens', async () => {
    let onState: ((state: 'open' | 'reconnecting') => void) | undefined
    const transport = {
      state: 'open',
      request: vi
        .fn()
        .mockRejectedValueOnce(new Error('Connection to the server was lost.'))
        .mockResolvedValueOnce({
          capabilities: {
            inventory: true,
            add: false,
            update: false,
            remove: false,
            reload: false,
            startOAuth: false,
            cancelOAuth: false,
          },
          servers: [],
        }),
      on: vi.fn(() => () => {}),
      onState: vi.fn((listener: typeof onState) => {
        onState = listener
        return () => undefined
      }),
    } as unknown as Transport
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByRole('alert')).toBeTruthy()
    act(() => onState?.('reconnecting'))
    act(() => onState?.('open'))

    expect(await screen.findByText('No MCP servers have been added to this project.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('refreshes when background MCP discovery finishes', async () => {
    const listeners = new Map<string, (value: never) => void>()
    const transport = {
      state: 'open',
      request: vi.fn(async () => ({
        capabilities: {
          inventory: true,
          add: true,
          update: true,
          remove: true,
          reload: true,
          startOAuth: true,
          cancelOAuth: false,
        },
        servers: [],
      })),
      on: vi.fn((channel: string, listener: (value: never) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      }),
      onState: vi.fn(() => () => {}),
    } as unknown as Transport
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    await waitFor(() => expect(transport.request).toHaveBeenCalledTimes(1))
    listeners.get('mcp.changed')?.({ provider: 'codex', projectPath: '/work/project' } as never)
    await waitFor(() => expect(transport.request).toHaveBeenCalledTimes(2))
  })

  it('keeps the current inventory visible during a background refresh', async () => {
    const listeners = new Map<string, (value: never) => void>()
    let resolveRefresh: ((value: unknown) => void) | undefined
    const refresh = new Promise((resolve) => {
      resolveRefresh = resolve
    })
    const inventory = {
      capabilities: {
        inventory: true,
        add: false,
        update: false,
        remove: false,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
      },
      servers: [
        {
          id: 'docs',
          scope: 'project' as const,
          enabled: true,
          auth: { status: 'not_required' as const },
          startup: { state: 'ready' as const },
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
      ],
    }
    let lists = 0
    const transport = {
      state: 'open',
      request: vi.fn(async (method: string) => {
        if (method === 'mcp.list') return lists++ === 0 ? inventory : refresh
        throw new Error(`unexpected ${method}`)
      }),
      on: vi.fn((channel: string, listener: (value: never) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      }),
      onState: vi.fn(() => () => {}),
    } as unknown as Transport
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('docs')).toBeTruthy()
    act(() =>
      listeners.get('mcp.changed')?.({
        provider: 'codex',
        projectPath: '/work/project',
      } as never),
    )
    await waitFor(() => expect(transport.request).toHaveBeenCalledTimes(2))

    expect(screen.getByText('docs')).toBeTruthy()
    expect(screen.queryByText('Loading MCP servers…')).toBeNull()

    await act(async () => resolveRefresh?.(inventory))
  })

  it('keeps a blocked-popup notice and prevents duplicate OAuth attempts until completion', async () => {
    const listeners = new Map<string, (value: never) => void>()
    const transport = {
      state: 'open',
      request: vi.fn(async (method: string) => {
        if (method === 'mcp.list') {
          return {
            capabilities: {
              inventory: true,
              add: false,
              update: false,
              remove: false,
              reload: false,
              startOAuth: true,
              cancelOAuth: false,
            },
            servers: [
              {
                id: 'docs',
                scope: 'project',
                enabled: true,
                auth: { status: 'sign_in_required', method: 'oauth' },
                startup: { state: 'ready' },
                tools: [],
                resources: [],
                resourceTemplates: [],
              },
            ],
          }
        }
        if (method === 'mcp.startOAuth') {
          return { loginId: 'login-1', authUrl: 'https://auth.example.test/' }
        }
        throw new Error(`unexpected ${method}`)
      }),
      on: vi.fn((channel: string, listener: (value: never) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      }),
      onState: vi.fn(() => () => {}),
    } as unknown as Transport
    vi.spyOn(window, 'open').mockImplementation(() => null)
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    const signIn = await screen.findByRole('button', { name: 'Sign in' })
    fireEvent.click(signIn)

    expect(
      await screen.findByText(
        'Your browser blocked the sign-in window. Open it yourself: https://auth.example.test/',
      ),
    ).toBeTruthy()
    expect((signIn as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(signIn)
    expect(
      vi.mocked(transport.request).mock.calls.filter(([method]) => method === 'mcp.startOAuth'),
    ).toHaveLength(1)

    act(() =>
      listeners.get('mcp.oauth')?.({
        provider: 'codex',
        projectPath: '/work/project',
        serverId: 'docs',
        loginId: 'another-login',
        success: true,
        error: null,
      } as never),
    )
    expect((signIn as HTMLButtonElement).disabled).toBe(true)

    act(() =>
      listeners.get('mcp.oauth')?.({
        provider: 'codex',
        projectPath: '/work/project',
        serverId: 'docs',
        loginId: 'login-1',
        success: true,
        error: null,
      } as never),
    )
    expect(await screen.findByText('MCP sign-in completed.')).toBeTruthy()
    expect((signIn as HTMLButtonElement).disabled).toBe(false)
  })

  it('settles OAuth when completion arrives before the start response', async () => {
    const listeners = new Map<string, (value: never) => void>()
    let resolveStart: ((value: { loginId: string; authUrl: string }) => void) | undefined
    const start = new Promise<{ loginId: string; authUrl: string }>((resolve) => {
      resolveStart = resolve
    })
    const transport = {
      state: 'open',
      request: vi.fn(async (method: string) => {
        if (method === 'mcp.list') {
          return {
            capabilities: {
              inventory: true,
              add: false,
              update: false,
              remove: false,
              reload: false,
              startOAuth: true,
              cancelOAuth: false,
            },
            servers: [
              {
                id: 'docs',
                scope: 'project',
                enabled: true,
                auth: { status: 'sign_in_required', method: 'oauth' },
                startup: { state: 'ready' },
                tools: [],
                resources: [],
                resourceTemplates: [],
              },
            ],
          }
        }
        if (method === 'mcp.startOAuth') return start
        throw new Error(`unexpected ${method}`)
      }),
      on: vi.fn((channel: string, listener: (value: never) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      }),
      onState: vi.fn(() => () => {}),
    } as unknown as Transport
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    const signIn = await screen.findByRole('button', { name: 'Sign in' })
    fireEvent.click(signIn)
    act(() =>
      listeners.get('mcp.oauth')?.({
        provider: 'codex',
        projectPath: '/work/project',
        serverId: 'docs',
        loginId: 'login-1',
        success: true,
        error: null,
      } as never),
    )
    expect((signIn as HTMLButtonElement).disabled).toBe(true)

    await act(async () =>
      resolveStart?.({ loginId: 'login-1', authUrl: 'https://auth.example.test/' }),
    )

    expect(await screen.findByText('MCP sign-in completed.')).toBeTruthy()
    expect((signIn as HTMLButtonElement).disabled).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  it('ignores a completed change after switching projects', async () => {
    Object.defineProperty(window, 'confirm', { configurable: true, value: () => true })
    let finishChange: (() => void) | undefined
    const change = new Promise<void>((resolve) => {
      finishChange = resolve
    })
    const inventory = (id: string) => ({
      capabilities: {
        inventory: true,
        add: true,
        update: false,
        remove: true,
        reload: false,
        startOAuth: false,
        cancelOAuth: false,
      },
      servers: [
        {
          id,
          scope: 'project',
          enabled: true,
          auth: { status: 'not_required' },
          startup: { state: 'ready' },
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
      ],
    })
    const transport = client(async (method, params) => {
      const projectPath = (params as { projectPath: string }).projectPath
      if (method === 'mcp.list') return inventory(projectPath === '/work/alpha' ? 'alpha' : 'beta')
      if (method === 'mcp.remove') return change
      throw new Error(`unexpected ${method}`)
    })
    const view = render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/alpha"
        projectName="Alpha"
      />,
    )

    expect(await screen.findByText('alpha')).toBeTruthy()
    chooseAction('alpha', 'Remove')
    view.rerender(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/beta"
        projectName="Beta"
      />,
    )
    expect(screen.getByText('Loading MCP servers…')).toBeTruthy()
    expect(await screen.findByText('beta')).toBeTruthy()

    await act(async () => finishChange?.())

    expect(screen.getByText('beta')).toBeTruthy()
    expect(
      vi
        .mocked(transport.request)
        .mock.calls.filter(
          ([method, params]) =>
            method === 'mcp.list' &&
            (params as { projectPath: string }).projectPath === '/work/alpha',
        ),
    ).toHaveLength(1)
  })

  it('keeps a row locked until its own change settles', async () => {
    Object.defineProperty(window, 'confirm', { configurable: true, value: () => true })
    const finishRemove = new Map<string, () => void>()
    const server = (id: string) => ({
      id,
      scope: 'project',
      enabled: true,
      auth: { status: 'not_required' },
      startup: { state: 'ready' },
      tools: [],
      resources: [],
      resourceTemplates: [],
    })
    const transport = client(async (method, params) => {
      if (method === 'mcp.list') {
        return {
          capabilities: {
            inventory: true,
            add: true,
            update: false,
            remove: true,
            reload: false,
            startOAuth: false,
            cancelOAuth: false,
          },
          servers: [server('alpha'), server('beta')],
        }
      }
      if (method === 'mcp.remove') {
        return new Promise<void>((resolve) =>
          finishRemove.set((params as { serverId: string }).serverId, resolve),
        )
      }
      throw new Error(`unexpected ${method}`)
    })
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('beta')).toBeTruthy()
    const alphaActions = screen.getByRole('button', { name: 'alpha actions' }) as HTMLButtonElement
    const betaActions = screen.getByRole('button', { name: 'beta actions' }) as HTMLButtonElement
    chooseAction('alpha', 'Remove')
    chooseAction('beta', 'Remove')
    expect(alphaActions.disabled).toBe(true)
    act(() => finishRemove.get('alpha')?.())

    await waitFor(() => expect(alphaActions.disabled).toBe(false))
    expect(betaActions.disabled).toBe(true)
    fireEvent.click(betaActions)
    expect(screen.queryByRole('menuitem', { name: 'Remove' })).toBeNull()
    expect(
      vi
        .mocked(transport.request)
        .mock.calls.filter(([method]) => method === 'mcp.remove')
        .map(([, params]) => (params as { serverId: string }).serverId),
    ).toEqual(['alpha', 'beta'])
  })

  it('adds and removes project servers', async () => {
    Object.defineProperty(window, 'confirm', { configurable: true, value: () => true })
    const transport = client(async (method) => {
      if (method === 'mcp.list') {
        return {
          capabilities: {
            inventory: true,
            add: true,
            update: true,
            remove: true,
            reload: true,
            startOAuth: true,
            cancelOAuth: false,
          },
          servers: [
            {
              id: 'github',
              scope: 'project',
              enabled: true,
              auth: { status: 'not_required' },
              startup: { state: 'ready' },
              tools: [],
              resources: [],
              resourceTemplates: [],
            },
          ],
        }
      }
      if (method === 'mcp.add' || method === 'mcp.reload' || method === 'mcp.remove') return {}
      throw new Error(`unexpected ${method}`)
    })
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('github')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }))
    fireEvent.change(screen.getByLabelText('Server ID'), { target: { value: 'docs' } })
    fireEvent.change(screen.getByLabelText('Transport JSON', { exact: false }), {
      target: { value: '{"type":"http","url":"https://docs.example.test/mcp"}' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }))

    await waitFor(() => {
      expect(transport.request).toHaveBeenCalledWith('mcp.add', {
        provider: 'codex',
        projectPath: '/work/project',
        server: {
          id: 'docs',
          enabled: true,
          transport: { type: 'http', url: 'https://docs.example.test/mcp' },
        },
      })
    })

    chooseAction('github', 'Remove')
    await waitFor(() => {
      expect(transport.request).toHaveBeenCalledWith('mcp.remove', {
        provider: 'codex',
        projectPath: '/work/project',
        serverId: 'github',
      })
    })
  })
})

describe('opening the page again', () => {
  const docs = {
    capabilities: {
      inventory: true,
      add: true,
      update: true,
      remove: true,
      reload: false,
      startOAuth: false,
      cancelOAuth: false,
    },
    servers: [
      {
        id: 'docs',
        scope: 'project' as const,
        enabled: true,
        transport: { type: 'http' as const, url: 'https://docs.example.test/mcp' },
        auth: { status: 'not_required' as const },
        startup: { state: 'ready' as const },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ],
  }
  const page = (transport: Transport) => (
    <McpSettings
      transport={transport}
      provider="codex"
      providerName="Codex"
      projectPath="/work/project"
      projectName="Project"
    />
  )
  /** Lists answer only when the test says so, as a provider still starting does. */
  function slowClient() {
    const answers: Array<(value: unknown) => void> = []
    const listeners = new Map<string, (value: never) => void>()
    const transport = {
      state: 'open',
      request: vi.fn(
        (method: string) =>
          new Promise((resolve) => {
            if (method !== 'mcp.list') throw new Error(`unexpected ${method}`)
            answers.push(resolve)
          }),
      ),
      on: vi.fn((channel: string, listener: (value: never) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      }),
      onState: vi.fn(() => () => {}),
    } as unknown as Transport
    const lists = () => vi.mocked(transport.request).mock.calls.length
    return { transport, answers, listeners, lists }
  }

  it('opens on the list it showed last time and asks again behind it', async () => {
    const { transport, answers, lists } = slowClient()
    const first = render(page(transport))
    // Before any list arrives the page says it is loading; that is the first visit.
    expect(screen.getByText('Loading MCP servers…')).toBeTruthy()
    await waitFor(() => expect(lists()).toBe(1))
    await act(async () => answers[0]?.(docs))
    expect(screen.getByText('docs')).toBeTruthy()
    first.unmount()

    render(page(transport))
    // The second visit shows the servers in its first render, with no answer yet.
    expect(screen.getByText('docs')).toBeTruthy()
    expect(screen.queryByText('Loading MCP servers…')).toBeNull()
    await waitFor(() => expect(lists()).toBe(2))
    await act(async () => answers[1]?.({ ...docs, servers: [] }))
    expect(screen.queryByText('docs')).toBeNull()
    expect(screen.getByText('No MCP servers have been added to this project.')).toBeTruthy()
    expect(lists()).toBe(2)
  })

  it("opens on the list the composer's @ menu read, and joins a read on its way", async () => {
    const { transport, answers, lists } = slowClient()
    const place = { provider: 'codex' as const, projectPath: '/work/project' }
    const composer = loadInventory(transport, 'mcp', place)
    await waitFor(() => expect(lists()).toBe(1))
    await act(async () => answers[0]?.(docs))
    await composer
    // The composer reads again; the page opening now shares that read.
    void loadInventory(transport, 'mcp', place)

    render(page(transport))
    expect(screen.getByText('docs')).toBeTruthy()
    await act(async () => undefined)
    expect(lists()).toBe(2)
  })

  it('asks anew after a change instead of joining a read that started before it', async () => {
    const { transport, answers, listeners, lists } = slowClient()
    render(page(transport))
    await waitFor(() => expect(lists()).toBe(1))
    act(() =>
      listeners.get('mcp.changed')?.({ provider: 'codex', projectPath: '/work/project' } as never),
    )
    await waitFor(() => expect(lists()).toBe(2))
    // The read from before the change answers last and must not win.
    await act(async () => answers[1]?.(docs))
    await act(async () => answers[0]?.({ ...docs, servers: [] }))
    expect(screen.getByText('docs')).toBeTruthy()
    expect(
      cachedInventory(transport, 'mcp', { provider: 'codex', projectPath: '/work/project' }),
    ).toEqual(docs)
  })
})

describe('MCP server actions', () => {
  const claudeCapabilities = {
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
  }
  const inherited = (id: string, extra: Record<string, unknown>) => ({
    id,
    scope: 'global',
    enabled: true,
    auth: { status: 'not_required' },
    startup: { state: 'ready' },
    tools: [],
    resources: [],
    resourceTemplates: [],
    ...extra,
  })
  const claudeServers = [
    inherited('linear', { oauth: true, removable: true }),
    inherited('notion', {
      oauth: true,
      removable: true,
      auth: { status: 'sign_in_required', method: 'oauth' },
      startup: { state: 'stopped' },
    }),
    inherited('claude.ai Gmail', {
      displayName: 'Gmail',
      oauth: false,
      removable: false,
      auth: { status: 'sign_in_required', method: 'oauth' },
      startup: { state: 'stopped' },
    }),
    inherited('plugin:acme:docs', { displayName: 'docs', removable: false }),
  ]
  const menu = (server: string) => {
    fireEvent.click(screen.getByRole('button', { name: `${server} actions` }))
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    return items
  }

  it('offers what the provider can do with each inherited server', async () => {
    const transport = client(async (method) => {
      if (method === 'mcp.list') return { capabilities: claudeCapabilities, servers: claudeServers }
      throw new Error(`unexpected ${method}`)
    })
    render(
      <McpSettings
        transport={transport}
        provider="claude-code"
        providerName="Claude Code"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('linear')).toBeTruthy()
    expect(menu('linear')).toEqual(['Sign in again', 'Reconnect', 'Sign out', 'Remove'])
    // Waiting for a sign-in: the row's own button signs in; nothing else applies yet.
    expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1)
    expect(menu('notion')).toEqual(['Remove'])
    // A connector signs in where it comes from, and is not Claude's to remove.
    expect(screen.queryByRole('button', { name: 'Gmail actions' })).toBeNull()
    expect(screen.getByText(/Sign in through Claude Code itself/)).toBeTruthy()
    // A plugin's server can only reconnect.
    expect(menu('docs')).toEqual(['Reconnect'])
  })

  it('signs out, reconnects and removes an inherited server', async () => {
    const confirm = vi.fn(() => true)
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirm })
    const transport = client(async (method) => {
      if (method === 'mcp.list') return { capabilities: claudeCapabilities, servers: claudeServers }
      if (method === 'mcp.signOut' || method === 'mcp.reconnect') return {}
      if (method === 'mcp.removeInherited') return {}
      throw new Error(`unexpected ${method}`)
    })
    render(
      <McpSettings
        transport={transport}
        provider="claude-code"
        providerName="Claude Code"
        projectPath="/work/project"
        projectName="Project"
      />,
    )
    const place = { provider: 'claude-code', projectPath: '/work/project', serverId: 'linear' }

    expect(await screen.findByText('linear')).toBeTruthy()
    chooseAction('linear', 'Sign out')
    expect(await screen.findByText('Signed out of linear.')).toBeTruthy()
    expect(transport.request).toHaveBeenCalledWith('mcp.signOut', place)

    chooseAction('linear', 'Reconnect')
    expect(await screen.findByText('Reconnected linear.')).toBeTruthy()
    expect(transport.request).toHaveBeenCalledWith('mcp.reconnect', place)

    chooseAction('linear', 'Remove')
    expect(confirm).toHaveBeenCalledWith(
      'Remove linear from Claude Code’s settings? It goes for every project, and for Claude Code outside TasteCode too.',
    )
    expect(
      await screen.findByText('Removed linear. Open chats keep it until they start again.'),
    ).toBeTruthy()
    expect(transport.request).toHaveBeenCalledWith('mcp.removeInherited', place)
    // Nothing asked the provider to reload: these actions apply themselves.
    expect(
      vi.mocked(transport.request).mock.calls.filter(([method]) => method === 'mcp.reload'),
    ).toEqual([])
  })

  it('keeps an inherited server when removal is not confirmed, and shows a refusal', async () => {
    Object.defineProperty(window, 'confirm', { configurable: true, value: () => false })
    const transport = client(async (method) => {
      if (method === 'mcp.list') return { capabilities: claudeCapabilities, servers: claudeServers }
      if (method === 'mcp.signOut') throw new Error('No MCP server named "linear".')
      throw new Error(`unexpected ${method}`)
    })
    render(
      <McpSettings
        transport={transport}
        provider="claude-code"
        providerName="Claude Code"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('linear')).toBeTruthy()
    chooseAction('linear', 'Remove')
    expect(
      vi.mocked(transport.request).mock.calls.some(([method]) => method === 'mcp.removeInherited'),
    ).toBe(false)

    chooseAction('linear', 'Sign out')
    expect(await screen.findByText('No MCP server named "linear".')).toBeTruthy()
    const actions = screen.getByRole('button', { name: 'linear actions' }) as HTMLButtonElement
    expect(actions.disabled).toBe(false)
  })

  it('signs in again to a server Codex holds a sign-in for, and signs out of only OAuth ones', async () => {
    const transport = client(async (method) => {
      if (method === 'mcp.list') {
        return {
          capabilities: {
            inventory: true,
            add: true,
            update: true,
            remove: true,
            reload: true,
            startOAuth: true,
            cancelOAuth: false,
            signOut: true,
            removeInherited: true,
          },
          servers: [
            inherited('github', { auth: { status: 'authenticated', method: 'oauth' } }),
            inherited('search', { auth: { status: 'authenticated', method: 'bearer' } }),
          ],
        }
      }
      if (method === 'mcp.startOAuth') {
        return { loginId: 'login-1', authUrl: 'https://auth.example.test/' }
      }
      throw new Error(`unexpected ${method}`)
    })
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(
      <McpSettings
        transport={transport}
        provider="codex"
        providerName="Codex"
        projectPath="/work/project"
        projectName="Project"
      />,
    )

    expect(await screen.findByText('github')).toBeTruthy()
    expect(menu('github')).toEqual(['Sign in again', 'Sign out', 'Remove'])
    expect(menu('search')).toEqual(['Remove'])
    chooseAction('github', 'Sign in again')
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(
        'https://auth.example.test/',
        '_blank',
        'noopener,noreferrer',
      ),
    )
    expect(transport.request).toHaveBeenCalledWith('mcp.startOAuth', {
      provider: 'codex',
      projectPath: '/work/project',
      serverId: 'github',
    })
  })
})
