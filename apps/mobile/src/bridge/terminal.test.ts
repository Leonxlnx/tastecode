import { describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  send: vi.fn((_frame: string) => false),
  addListener: vi.fn((_event: string, _listener: (e: { frames: string[] }) => void) => ({
    remove: vi.fn(),
  })),
}))
const connection = vi.hoisted(() => ({
  status: { get: vi.fn(() => ({ phase: 'open' })), subscribe: vi.fn((_changed: () => void) => {}) },
  on: () => () => {},
  onGap: () => () => {},
  request: vi.fn(async (method: string) =>
    method === 'system.info' ? { platform: 'darwin' } : { terminalId: 'shell' },
  ),
}))
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: vi.fn() } }))
vi.mock('../../modules/tastecode-link', () => ({ TasteLink: native }))
vi.mock('../state/app', () => ({ connection, pairing: { get: () => ({ key: 'owner' }) } }))
import { actions, start } from './terminal'

describe('live terminal bridge', () => {
  let generation = 0
  start((_, state) => {
    generation = (state as { generation: number }).generation
  })
  function perform(type: string, fields = {}) {
    return actions['terminal.' + type]!({
      type: 'terminal.' + type,
      token: 'view',
      owner: 'owner',
      id: 'shell',
      generation,
      ...fields,
    })
  }
  it('rejects input at the native send boundary without queuing it', async () => {
    perform('watch')
    await expect(perform('input', { data: 'a' })).rejects.toThrow('not sent')
    expect(connection.request).not.toHaveBeenCalled()
    const old = generation
    connection.status.get.mockReturnValue({ phase: 'waiting' })
    connection.status.subscribe.mock.calls[0]![0]()
    expect(() => perform('input', { data: 'b' })).toThrow()
    connection.status.get.mockReturnValue({ phase: 'open' })
    connection.status.subscribe.mock.calls[0]![0]()
    perform('watch')
    expect(() => perform('input', { data: 'c', generation: old })).toThrow()
    expect(native.send).toHaveBeenCalledTimes(1)
  })
  it('passes back server errors and ignores unrelated responses', async () => {
    perform('watch')
    native.send.mockReturnValue(true)
    const pending = perform('input', { data: 'z' })
    const { id } = JSON.parse(native.send.mock.lastCall![0])
    native.addListener.mock.lastCall![1]({
      frames: ['{"id":"other"}', JSON.stringify({ id, error: { message: 'closed' } })],
    })
    await expect(pending).rejects.toThrow('closed')
  })
  it('opens the requested chat and runs the script once in its own shell', async () => {
    native.send.mockReturnValue(true)
    const reply = perform('open', {
      threadId: 'thread',
      projectPath: 'repo',
      run: 'npm run test',
      columns: 60,
      rows: 20,
    })
    const frame = JSON.parse(native.send.mock.lastCall![0])
    expect(frame).toMatchObject({
      method: 'terminal.run',
      params: {
        threadId: 'thread',
        projectPath: 'repo',
        run: 'npm run test',
        columns: 60,
        rows: 20,
      },
    })
    native.addListener.mock.lastCall![1]({
      frames: [JSON.stringify({ id: frame.id, result: { terminalId: 'shell' } })],
    })
    await expect(reply).resolves.toEqual({ terminalId: 'shell' })
  })

  it('puts watch and unwatch on the same live link with no reconnect queue', async () => {
    native.send.mockReturnValue(true)
    perform('watch')
    const reply = perform('read', { offset: 0 })
    const frame = JSON.parse(native.send.mock.lastCall![0])
    expect(frame.method).toBe('terminal.watch')
    perform('leave')
    expect(JSON.parse(native.send.mock.lastCall![0]).method).toBe('terminal.unwatch')
    native.addListener.mock.lastCall![1]({ frames: [JSON.stringify({ id: frame.id, result: {} })] })
    await expect(reply).rejects.toThrow('closed')
  })
})
