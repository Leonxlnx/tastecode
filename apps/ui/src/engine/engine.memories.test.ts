// @vitest-environment happy-dom
import type { HostMessage } from '@yolren/contracts'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => void vi.unstubAllEnvs())

// Through the whole engine, as the window asks: a family of messages it does not take goes to the
// host instead, where nobody answers.
it('reads what is remembered when the window asks for it', async () => {
  vi.stubEnv('VITE_ENGINE_TRANSPORT', 'demo')
  const { startEngine } = await import('./index')
  const engine = startEngine()
  const said: HostMessage[] = []
  engine.on((message) => void said.push(message))
  expect(engine.handles({ type: 'memories.watch' })).toBe(true)
  engine.send({ type: 'memories.watch' })
  await vi.waitFor(
    () =>
      expect(said).toContainEqual({
        type: 'memories.state',
        memories: expect.objectContaining({
          known: true,
          available: true,
          on: true,
          list: expect.arrayContaining([expect.objectContaining({ text: 'No emojis.' })]),
        }),
      }),
    { timeout: 20_000 },
  )
}, 30_000)
