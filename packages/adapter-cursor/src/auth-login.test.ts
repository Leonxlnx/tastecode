import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

const spawned: Array<{ args: string[]; env: NodeJS.ProcessEnv | undefined; child: FakeChild }> = []

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  pid = 1
  exitCode: number | null = null
}

vi.mock('./launch.js', () => ({
  CURSOR_COMMAND_TIMEOUT_MS: 30_000,
  runCursorAgent: vi.fn(),
  spawnCursorAgent: (_command: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    const child = new FakeChild()
    spawned.push({ args, env: options?.env, child })
    return child
  },
}))
vi.mock('@harness/proc', () => ({ killTree: async () => undefined }))

const { cursorLoginUrl, startCursorLogin } = await import('./auth.js')

// What `cursor-agent login` printed with NO_OPEN_BROWSER=1 (2026.12.04-3564be9,
// captured 2026-12-20 in an empty config folder; the challenge and uuid replaced).
const PRINTED =
  'Starting login process...\nAuthenticating with Cursor...\nWaiting for browser authentication...\n' +
  'Open a browser and navigate to this link: https://cursor.com/loginDeepControl?challenge=abc&uuid=def&mode=login&redirectTarget=cli&supportsSelectedTeamLogin=true\n'

afterEach(() => {
  spawned.length = 0
})

describe('Cursor sign-in link', () => {
  it('reads the page cursor-agent login prints', () => {
    expect(cursorLoginUrl(PRINTED)).toBe(
      'https://cursor.com/loginDeepControl?challenge=abc&uuid=def&mode=login&redirectTarget=cli&supportsSelectedTeamLogin=true',
    )
  })

  it('takes no half-printed link and no other site', () => {
    expect(cursorLoginUrl('navigate to this link: https://cursor.com/loginDeep')).toBeUndefined()
    expect(cursorLoginUrl('see https://example.com/x \n')).toBeUndefined()
  })

  it('starts with the CLI opener off and answers with the printed page', async () => {
    const starting = startCursorLogin(() => undefined)
    const run = spawned[0]!
    expect(run.args).toEqual(['login'])
    expect(run.env).toMatchObject({ NO_OPEN_BROWSER: '1' })
    // The link arrives split over two chunks.
    run.child.stdout.write(PRINTED.slice(0, 150))
    run.child.stdout.write(PRINTED.slice(150))
    const login = await starting
    expect(login.authUrl).toMatch(/^https:\/\/cursor\.com\/loginDeepControl\?/)
  })

  it('goes on without a link when none is printed in time', async () => {
    const login = await startCursorLogin(() => undefined, { urlWaitMs: 10 })
    expect(login.authUrl).toBeUndefined()
    expect(login.loginId).toBeTruthy()
  })

  it('reports the end of the CLI as before', async () => {
    const results: Array<{ success: boolean }> = []
    const starting = startCursorLogin((result) => results.push(result), { urlWaitMs: 10_000 })
    spawned[0]!.child.emit('exit', 0)
    await starting
    await vi.waitFor(() => expect(results).toEqual([expect.objectContaining({ success: true })]))
  })
})
