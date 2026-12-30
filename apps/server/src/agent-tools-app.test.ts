import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AgentToolsEndpoint,
  type AgentToolsBroker,
  type AppToolsBroker,
} from './agent-tools-mcp.js'
import { AppCommandCoordinator, AppCommandError } from './app-commands.js'

/** The agent tools app_read and app_change: what they offer, and the hard line of app_change. */

const broker = (): AgentToolsBroker => ({
  listModels: vi.fn(async () => ({})),
  start: vi.fn(async () => ({})),
  wait: vi.fn(async () => ({})),
  stop: vi.fn(async () => ({})),
  usageLimits: vi.fn(async () => ({
    providers: [{ provider: 'claude-code', windows: [{ usedPercent: 40, resetsAt: 1 }] }],
  })),
})

const appBroker = (): AppToolsBroker & {
  read: ReturnType<typeof vi.fn>
  change: ReturnType<typeof vi.fn>
} => ({
  read: vi.fn(async () => ({
    commandId: '00000000-0000-4000-8000-000000000001',
    ok: true as const,
    state: {
      settings: [
        {
          key: 'theme' as const,
          changeable: true,
          value: 'dark',
          allowed: ['system', 'light', 'dark'],
        },
      ],
      page: 'chat',
      chatShown: true,
    },
  })),
  change: vi.fn(async (_caller, change: { key: 'theme'; value: string }) => ({
    commandId: '00000000-0000-4000-8000-000000000002',
    ok: true as const,
    changed: { key: change.key, before: 'dark', after: change.value },
  })),
})

const endpoints: AgentToolsEndpoint[] = []
afterEach(async () => {
  await Promise.all(endpoints.splice(0).map((endpoint) => endpoint.close()))
})

function post(url: string, body: string, authorization: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', authorization } },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks).toString()))
      },
    )
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

async function open(app?: AppToolsBroker, tools = broker()) {
  const endpoint = new AgentToolsEndpoint(tools, undefined, undefined, app)
  endpoints.push(endpoint)
  const url = await endpoint.url()
  const grant = endpoint.grant()
  grant.bind('chat-1')
  const rpc = async (method: string, params?: unknown) =>
    JSON.parse(
      await post(
        url,
        JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        grant.authorization,
      ),
    )
  const call = async (name: string, args: unknown) => {
    const reply = await rpc('tools/call', { name, arguments: args })
    return reply.result as { content: Array<{ text: string }>; isError?: true }
  }
  return { rpc, call, tools }
}

describe('app tools', () => {
  it('are offered only where a window can answer them', async () => {
    const names = async (app?: AppToolsBroker) =>
      ((await (await open(app)).rpc('tools/list')).result.tools as Array<{ name: string }>).map(
        (tool) => tool.name,
      )
    expect(await names()).not.toContain('app_read')
    expect(await names(appBroker())).toEqual(expect.arrayContaining(['app_read', 'app_change']))
  })

  it('marks app_read read-only and app_change not, so Ask first asks for a change', async () => {
    const { rpc } = await open(appBroker())
    const tools = (await rpc('tools/list')).result.tools as Array<{
      name: string
      annotations: { readOnlyHint: boolean }
    }>
    expect(tools.find((tool) => tool.name === 'app_read')?.annotations.readOnlyHint).toBe(true)
    expect(tools.find((tool) => tool.name === 'app_change')?.annotations.readOnlyHint).toBe(false)
  })

  it('reads the window and the plan limits in one answer, changing nothing', async () => {
    const app = appBroker()
    const { call, tools } = await open(app)
    const result = await call('app_read', {})
    expect(result.isError).toBeUndefined()
    const read = JSON.parse(result.content[0]!.text)
    expect(read.window.settings[0]).toEqual({
      key: 'theme',
      changeable: true,
      value: 'dark',
      allowed: ['system', 'light', 'dark'],
    })
    expect(read.limits.providers[0].windows[0].usedPercent).toBe(40)
    expect(tools.usageLimits).toHaveBeenCalledTimes(1)
    expect(app.change).not.toHaveBeenCalled()
  })

  it('still reads the limits when no window answers', async () => {
    const app = appBroker()
    app.read.mockRejectedValueOnce(new AppCommandError('No window is open.'))
    const { call } = await open(app)
    const read = JSON.parse((await call('app_read', {})).content[0]!.text)
    expect(read.window).toEqual({ unavailable: 'No window is open.' })
    expect(read.limits).not.toBeNull()
  })

  it.each([
    ['theme', 'light'],
    ['bulletLists', false],
    ['homeWords', 'ship it, dock gently'],
  ])('changes %s, the before value coming back for Undo', async (key, value) => {
    const app = appBroker()
    const { call } = await open(app)
    const result = await call('app_change', { key, value })
    expect(result.isError).toBeUndefined()
    expect(app.change).toHaveBeenCalledWith(
      { threadId: 'chat-1' },
      { key, value },
      expect.anything(),
    )
    expect(JSON.parse(result.content[0]!.text).changed).toMatchObject({ key, after: value })
  })

  // THE HARD LINE: each refusal, and no window ever hears of it.
  it.each([
    ['the mode', 'mode', 'full'],
    ['approvals', 'approval', 'full'],
    ['permissions', 'permissions', 'bypass'],
    ['computer use', 'computerUse', true],
    ['an account', 'account', 'acc-2'],
    ['signing in', 'signIn', true],
    ['signing out', 'signOut', true],
    ['connections', 'connections', 'add'],
    ['MCP servers', 'mcpServers', 'add'],
    ['skills', 'skills', 'off'],
    ['a paid tier', 'serviceTier', 'priority'],
    ['the model', 'model', 'other'],
    ['updates', 'update', 'install'],
    ['another chat', 'thread', 'chat-2'],
    ['sub-agents', 'subagents', true],
    ['a prototype key', '__proto__', 'x'],
    ['notifications (read only since the review)', 'notifications', 'off'],
    ['what sending does while the agent works', 'whileWorking', 'now'],
  ])('refuses %s', async (_what, key, value) => {
    const app = appBroker()
    const { call } = await open(app)
    const result = await call('app_change', { key, value })
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toMatch(/refuses this/)
    expect(app.change).not.toHaveBeenCalled()
  })

  it('refuses a value the setting does not take, and extra fields', async () => {
    const app = appBroker()
    const { call } = await open(app)
    expect((await call('app_change', { key: 'theme', value: 'neon' })).isError).toBe(true)
    expect((await call('app_change', { key: 'bulletLists', value: 'yes' })).isError).toBe(true)
    expect((await call('app_change', { key: 'homeWords', value: ['ship it'] })).isError).toBe(true)
    expect(
      (await call('app_change', { key: 'theme', value: 'dark', threadId: 'chat-2' })).isError,
    ).toBe(true)
    expect(app.change).not.toHaveBeenCalled()
  })
})

describe('app_change in a turn that only plans', () => {
  it('is refused for every engine, before any window hears of it', async () => {
    const app = appBroker()
    const planning = vi.fn(() => true)
    const { call } = await open({ ...app, planning })
    const result = await call('app_change', { key: 'theme', value: 'dark' })
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toMatch(/only plans/)
    expect(planning).toHaveBeenCalledWith({ threadId: 'chat-1' })
    expect(app.change).not.toHaveBeenCalled()
  })

  it('still lets a plan turn read the app', async () => {
    const app = appBroker()
    const { call } = await open({ ...app, planning: () => true })
    expect((await call('app_read', {})).isError).toBeUndefined()
  })
})

describe('app command coordinator', () => {
  const coordinator = () => {
    const sent: Array<{ socket: object; command: { commandId: string; action: string } }> = []
    const c = new AppCommandCoordinator<object>(
      (socket, command) => sent.push({ socket, command }),
      50,
    )
    return { c, sent }
  }

  it('asks the window that shows the chat, else any window that answers app commands', async () => {
    const { c, sent } = coordinator()
    const a = {}
    const b = {}
    c.setCapability(a, true, ['other'])
    c.setCapability(b, true, ['chat-1'])
    const shown = c.read('chat-1')
    expect(sent.at(-1)?.socket).toBe(b)
    c.complete(b, { commandId: sent.at(-1)!.command.commandId, ok: true })
    await expect(shown).resolves.toMatchObject({ ok: true })
    void c.read('chat-9').catch(() => undefined)
    expect(sent.at(-1)?.socket).toBe(a)
  })

  it('fails at once with no window, and in time when a window is silent', async () => {
    const { c } = coordinator()
    await expect(c.read('chat-1')).rejects.toThrow(AppCommandError)
    c.setCapability({}, true)
    await expect(c.read('chat-1')).rejects.toThrow(/did not answer/)
  })

  it('carries a refusal from the window to the agent', async () => {
    const { c, sent } = coordinator()
    const a = {}
    c.setCapability(a, true, ['chat-1'])
    const asked = c.change('chat-1', { key: 'theme', value: 'dark' })
    c.complete(a, { commandId: sent[0]!.command.commandId, ok: false, error: 'Not now.' })
    await expect(asked).rejects.toThrow('Not now.')
  })

  it('sends a change only to the window that shows the chat', async () => {
    const { c, sent } = coordinator()
    c.setCapability({}, true, ['other-chat'])
    await expect(c.change('chat-1', { key: 'theme', value: 'dark' })).rejects.toThrow(
      /No .* window shows this chat/,
    )
    expect(sent).toHaveLength(0)
  })

  it('never sends a key outside the closed list, even when called directly', () => {
    const { c } = coordinator()
    c.setCapability({}, true, ['chat-1'])
    expect(() => c.change('chat-1', { key: 'mode', value: 'full' } as never)).toThrow()
  })

  it('takes no answer from another window', () => {
    const { c, sent } = coordinator()
    const a = {}
    c.setCapability(a, true, ['chat-1'])
    void c.read('chat-1').catch(() => undefined)
    expect(() => c.complete({}, { commandId: sent[0]!.command.commandId, ok: true })).toThrow()
  })
})
