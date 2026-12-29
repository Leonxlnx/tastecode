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
  Alert: { alert: vi.fn() },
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
  expect(() => pairWith(other, false)).toThrow(/computer key has changed/)
  expect(link.connect).not.toHaveBeenCalled()
  pairWith(code(computer.key))
  expect(() => pairWith(other, false)).toThrow(/computer key has changed/)
  expect(pairing.get()?.key).toBe(computer.key)
  expect(link.connect).toHaveBeenCalledTimes(1)
  expect(link.writePairing).not.toHaveBeenCalled()
  connection.stop()
})

it('switches by pin, clears the previous list and forgets only the active computer offline', async () => {
  const { connection, switchComputer, pairing, projects, forgetComputer } = await import('./app')
  const first = { name: 'A', key: 'B'.repeat(42) + 'A', port: 1, hosts: ['a.local'] }
  const second = { ...first, name: 'B', key: 'D'.repeat(42) + 'A' }
  link.readPairing.mockReturnValue(JSON.stringify({ ...first, others: [second] }))
  link.writePairing.mockImplementation((value: string) => link.readPairing.mockReturnValue(value))
  projects.state.set({ status: 'ready', projects: [], activity: { chat: 1 }, error: undefined })
  expect(() => switchComputer('unknown')).toThrow(/Pair/)
  switchComputer(second.key)
  expect(pairing.get()?.name).toBe('B')
  expect(projects.state.get().activity).toEqual({})
  expect(await forgetComputer()).toBe(false)
  expect(pairing.get()?.name).toBe('A')
  expect(JSON.parse(link.readPairing()!)).toEqual({ ...first, others: [] })
  connection.stop()
})
