import { expect, it, vi } from 'vitest'

const link = vi.hoisted(() => ({
  readPairing: vi.fn<() => string | null>(),
  writePairing: vi.fn(),
  addListener: vi.fn(),
  connect: vi.fn(() => 1),
  close: vi.fn(),
}))
vi.mock('../../modules/tastecode-link', () => ({ TasteLink: link }))
vi.mock('expo-device', () => ({ deviceName: 'Test phone' }))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: vi.fn() },
}))

it('keeps the trusted computer pinned even while a replacement code is being verified', async () => {
  const computer = {
    name: 'Desktop',
    key: 'B'.repeat(42) + 'A',
    port: 4317,
    hosts: ['desktop.local'],
  }
  link.readPairing.mockReturnValue(JSON.stringify(computer))
  const { connection, pairWith, pairing } = await import('./app')
  const code = (key: string) => {
    const payload = {
      ...computer,
      v: 1,
      key,
      secret: 'C'.repeat(42) + 'A',
      expiresAt: Date.now() + 30_000,
    }
    return 'tastecode://pair?p=' + btoa(JSON.stringify(payload)).replace(/=+$/, '')
  }
  const other = code('D'.repeat(42) + 'A')
  expect(() => pairWith(other)).toThrow(/Forget the current computer/)
  expect(link.connect).not.toHaveBeenCalled()
  pairWith(code(computer.key))
  expect(() => pairWith(other)).toThrow(/Forget the current computer/)
  expect(pairing.get()?.key).toBe(computer.key)
  expect(link.connect).toHaveBeenCalledTimes(1)
  expect(link.writePairing).not.toHaveBeenCalled()
  connection.stop()
})
