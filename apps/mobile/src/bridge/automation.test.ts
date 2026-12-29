import { beforeEach, expect, it, vi } from 'vitest'

const { request, status } = vi.hoisted(() => ({ request: vi.fn(), status: { phase: 'open' } }))
vi.mock('../../modules/tastecode-link', () => ({ TasteLink: {} }))
vi.mock('../state/app', () => ({
  pairing: { get: () => ({ key: 'test-computer' }) },
  connection: { status: { get: () => status }, request },
  sessions: {
    peek: () => ({
      state: {
        get: () => ({ status: 'ready', view: { items: [], turnEnded: {}, turnStatus: {} } }),
      },
    }),
  },
  catalog: {
    state: {
      get: () => ({
        sources: [
          {
            key: 'one',
            status: 'ready',
            provider: 'api',
            connectionId: 'myConnection',
            name: 'One',
            models: [{ id: 'm/x', displayName: 'M' }],
          },
          {
            key: 'two',
            status: 'ready',
            provider: 'acp',
            agent: 'runner',
            name: 'Two',
            models: [],
            capabilities: { askFirst: false, plan: 'native' },
          },
        ],
      }),
    },
    hidden: { get: () => new Set() },
  },
}))
import { actions, historyDay } from './automation'
function run(name: string, fields: Record<string, unknown> = {}) {
  const type = 'automation.' + name
  return Promise.resolve().then(() => actions[type]!({ type, ...fields }))
}
beforeEach(() => {
  request.mockReset()
  status.phase = 'open'
})

it('never queues an offline write, including a disconnect after reading', async () => {
  status.phase = 'waiting'
  await expect(run('panic')).rejects.toThrow(/Connect/)
  expect(request).not.toHaveBeenCalled()
  status.phase = 'open'
  request.mockImplementationOnce(async () => {
    status.phase = 'waiting'
    return { keys: [] }
  })
  await expect(run('model', { source: 'one', model: 'm/x', on: false })).rejects.toThrow(/Connect/)
  expect(request).toHaveBeenCalledTimes(1)
})
it('reads fresh hidden keys and preserves other sources when hiding a model', async () => {
  request.mockResolvedValueOnce({ keys: ['other'] })
  await run('model', { source: 'one', model: 'm/x', on: false })
  expect(request.mock.calls).toEqual([
    ['models.hidden', {}],
    ['models.setHidden', { keys: ['other', 'api:myConnection:m%2Fx'] }],
  ])
})
it('never writes defaults if a read fails', async () => {
  for (const [name, input] of [
    ['note', { on: true }],
    ['helper', { field: 'accounts', on: true }],
    ['saveSchedule', { id: 'saved' }],
    ['model', { source: 'one', on: true }],
  ] as const) {
    request.mockReset().mockRejectedValueOnce(new Error('Read failed'))
    await expect(run(name, input)).rejects.toThrow('Read failed')
    expect(request).toHaveBeenCalledTimes(1)
  }
})
it('sends only allowed fields and keeps all other sub-agent preferences', async () => {
  request.mockResolvedValueOnce({
    otherProviders: true,
    continueAfterRestart: false,
    accounts: 'same',
  })
  await run('helper', { field: 'accounts', on: true, otherProviders: false })
  expect(request).toHaveBeenLastCalledWith('subagents.updateSettings', {
    otherProviders: true,
    continueAfterRestart: false,
    accounts: 'spread',
  })
  await run('savePrompt', { name: 'Patch', text: 'Review', provider: 'extra' })
  expect(request).toHaveBeenLastCalledWith('savedPrompts.save', { name: 'Patch', text: 'Review' })
})
it('limits background work to this chat and excludes connections from checkers', async () => {
  request
    .mockResolvedValueOnce({
      tasks: [
        { id: 'x', description: 'serve', threadId: 'one', startedAt: 1 },
        { id: 'y', threadId: 'two' },
      ],
    })
    .mockResolvedValueOnce({ until: null })
  const work = await run('work', { threadId: 'one' })
  expect(work).toMatchObject({ tasks: [{ id: 'x' }] })
  const choices = (await run('options')) as { id: string; check: boolean }[]
  expect(choices.map((c) => c.check)).toEqual([false, true])
  await expect(
    run('check', { threadId: 'one', turnId: 'turn', choice: choices[0]!.id }),
  ).rejects.toThrow()
  await run('check', { threadId: 'one', turnId: 'turn', choice: choices[1]!.id })
  expect(request).toHaveBeenLastCalledWith('thread.checkTurn', {
    provider: 'acp',
    agent: 'runner',
    threadId: 'one',
    turnId: 'turn',
  })
})
it('keeps transport configuration out of the phone screen and respects reconnect support', async () => {
  request.mockResolvedValueOnce({
    capabilities: { inventory: true, reconnect: false },
    servers: [
      { id: 'tools', enabled: true, transport: { url: 'private' }, startup: { state: 'ready' } },
    ],
  })
  const view = await run('servers', { source: 'one', projectPath: 'folder' })
  expect(view).toMatchObject({ items: [{ id: 'tools', detail: 'ready', canChange: false }] })
  expect(JSON.stringify(view)).not.toContain('private')
})
it('reports partial stop failures verbatim', async () => {
  request.mockResolvedValueOnce({
    sessions: [
      { threadId: 'a', status: 'interrupted' },
      { threadId: 'b', status: 'failed', error: 'Still busy' },
    ],
  })
  expect(await run('panic')).toEqual({ message: 'Stopped 1 of 2 chats.\nb: Still busy' })
})

it('matches server actions to the reported capabilities and selected project', async () => {
  request.mockResolvedValueOnce({
    capabilities: { inventory: true, add: true, remove: true, startOAuth: true, reconnect: true },
    servers: [
      {
        id: 'opaque',
        scope: 'global',
        enabled: true,
        auth: { status: 'sign_in_required', method: 'oauth' },
        tools: [{ name: 'read' }],
      },
    ],
  })
  const scope = { source: 'one', projectPath: 'folder' }
  expect(await run('servers', scope)).toMatchObject({
    items: [{ login: true, canChange: false, hide: true, remove: false, tools: ['read'] }],
  })
  await run('serverHide', { ...scope, serverId: 'opaque' })
  expect(request).toHaveBeenLastCalledWith('mcp.add', {
    provider: 'api',
    projectPath: 'folder',
    server: { id: 'opaque', enabled: false },
  })
  await run('installSkill', { ...scope, folderPath: 'skills/tidy' })
  expect(request).toHaveBeenLastCalledWith('skills.installFromFolder', {
    provider: 'api',
    projectPath: 'folder',
    folderPath: 'skills/tidy',
  })
})

it('validates writes and never sends a cached edit or launch command', async () => {
  const draft = {
    source: 'one',
    projectPath: 'folder',
    name: 'demo',
    url: 'https://example.invalid/',
    command: 'ignored',
  }
  await expect(run('archive', { days: -1 })).rejects.toThrow()
  await expect(run('serverSave', { ...draft, url: 'http://example.invalid/' })).rejects.toThrow(
    'HTTPS',
  )
  await expect(run('serverSave', { ...draft, url: 'file:///tmp' })).rejects.toThrow()
  await expect(run('serverSave', { ...draft, header: 'Auth' })).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  await run('serverSave', draft)
  expect(request.mock.calls[0]?.[1].server.transport).toEqual({
    type: 'http',
    url: draft.url,
    headers: {},
  })
  status.phase = 'waiting'
  await expect(run('serverSave', draft)).rejects.toThrow(/Connect/)
  expect(request).toHaveBeenCalledTimes(1)
})

it('only changes one shared preference, rejects invalid levels and refuses offline account actions', async () => {
  await run('preference', { field: 'whileWorking', value: 'now', notify: 'off' })
  expect(request).toHaveBeenCalledWith('preferences.update', { changes: { whileWorking: 'now' } })
  await expect(run('preference', { field: 'notify', value: 'unknown' })).rejects.toThrow()
  status.phase = 'waiting'
  await expect(run('githubLogout', { login: 'demo' })).rejects.toThrow(/Connect/)
  await expect(run('rebuild')).rejects.toThrow(/Connect/)
  expect(request).toHaveBeenCalledTimes(1)
})

it('labels history with the calendar day on the computer', () => {
  expect(historyDay('2026-12-23')).toBe('Wed 23 Dec')
})

it('keeps only a scoped sign-in handle across pages and cancels with it', async () => {
  const target = { source: 'one', projectPath: 'folder', serverId: 'tools' }
  const inventory = {
    capabilities: { inventory: true, cancelOAuth: true },
    servers: [
      { id: 'tools', enabled: true, auth: { status: 'sign_in_required', method: 'oauth' } },
    ],
  }
  request.mockResolvedValueOnce({ loginId: 'handle', authUrl: 'https://example.invalid/' })
  expect(await run('serverLogin', target)).toEqual({})
  request.mockResolvedValueOnce(inventory).mockResolvedValueOnce(inventory)
  expect(await run('servers', target)).toMatchObject({ items: [{ waiting: true }] })
  expect(await run('servers', { ...target, projectPath: 'other' })).toMatchObject({
    items: [{ waiting: false }],
  })
  await run('serverCancel', { ...target, loginId: 'ignored' })
  expect(request).toHaveBeenLastCalledWith(
    'mcp.cancelOAuth',
    expect.objectContaining({ loginId: 'handle' }),
  )
  request.mockResolvedValueOnce(inventory)
  expect(await run('servers', target)).toMatchObject({ items: [{ waiting: false }] })
})

it('waits across an unrelated update and ends only after authenticated inventory', async () => {
  const scope = { source: 'one', projectPath: 'demo', serverId: 'item' }
  request.mockResolvedValueOnce({ loginId: 'opaque' })
  await run('serverLogin', scope)
  for (const [status, waiting] of [
    ['sign_in_required', true],
    ['authenticated', false],
    ['sign_in_required', false],
  ]) {
    request.mockResolvedValueOnce({
      capabilities: { inventory: true },
      servers: [{ id: 'item', enabled: true, auth: { status, method: 'oauth' } }],
    })
    expect(await run('servers', scope)).toMatchObject({ items: [{ waiting }] })
  }
})

it('keeps schedule previews to the time and agent, with a state when needed', async () => {
  const schedule = {
    id: 'one',
    name: 'Report',
    provider: 'api',
    connectionId: 'myConnection',
    rule: { kind: 'daily', time: '09:00' },
    paused: false,
  }
  request.mockResolvedValueOnce({ schedules: [schedule, { ...schedule, paused: true }] })
  expect(await run('schedules')).toMatchObject([
    { summary: 'Every day at 09:00 · One', status: undefined },
    { summary: 'Every day at 09:00 · One', status: 'Paused' },
  ])
})
