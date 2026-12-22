import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseCliOptions, runHeadlessCli } from './headless-cli.js'

const mocks = vi.hoisted(() => ({
  startServer: vi.fn((_options: { rendererOrigin?: string; accessToken?: string }) => ({
    close: async () => undefined,
    tokenLeft: process.env['HARNESS_ACCESS_TOKEN'],
  })),
}))
vi.mock('./server.js', () => ({ startServer: mocks.startServer }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  mocks.startServer.mockClear()
})

describe('headless CLI', () => {
  it('parses the serve command and listener port', () => {
    expect(parseCliOptions(['serve', '--port', '4400'])).toEqual({
      command: 'serve',
      port: 4400,
    })
  })

  it('uses the environment port and rejects invalid arguments', () => {
    expect(parseCliOptions(['serve'], { HARNESS_PORT: '5500' })).toEqual({
      command: 'serve',
      port: 5500,
    })
    expect(() => parseCliOptions(['pair'])).toThrow('Unknown argument: pair')
    expect(() => parseCliOptions(['--port', '70000'])).toThrow('between 1 and 65535')
  })

  it('trusts no HTTP renderer origin unless one is configured', async () => {
    // No renderer runs beside a headless server, so whatever page answers on
    // the dev renderer's port must not reach the control socket.
    vi.spyOn(process, 'once').mockReturnValue(process)
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)

    await runHeadlessCli(['serve'], {})
    await runHeadlessCli(['serve'], { HARNESS_RENDERER_ORIGIN: 'http://127.0.0.1:6100' })

    expect(mocks.startServer.mock.calls.map(([options]) => options.rendererOrigin)).toEqual([
      'file://',
      'http://127.0.0.1:6100',
    ])
  })

  it('keeps the access token out of what agents and terminals inherit', async () => {
    vi.spyOn(process, 'once').mockReturnValue(process)
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    vi.stubEnv('HARNESS_ACCESS_TOKEN', 'socket-token')
    const env = { ...process.env }

    await runHeadlessCli(['serve'], env)

    expect(mocks.startServer.mock.calls[0]![0].accessToken).toBe('socket-token')
    expect(mocks.startServer.mock.results[0]!.value.tokenLeft).toBeUndefined()
    expect(env).not.toHaveProperty('HARNESS_ACCESS_TOKEN')
  })
})
