import { expect, test, vi } from 'vitest'
import { actions } from './push'
const request = vi.hoisted(() => vi.fn())
vi.mock('../state/app', () => ({
  pairing: { get: () => ({ key: 'computer', deviceId: 'phone' }) },
  connection: { status: { get: () => ({ phase: 'open' }) }, request },
}))

test('only forwards a registration for this pairing and never selects a different phone', () => {
  const fields = {
    grant: 'a'.repeat(100),
    binding: 'b'.repeat(43),
    publicKey: 'c'.repeat(43),
    needs: true,
    finished: false,
  }
  const action = { type: 'push.register', owner: 'computer', deviceId: 'phone', ...fields }
  const register = actions['push.register']!
  expect(() => register({ ...action, owner: 'old' })).toThrow()
  expect(() => register({ ...action, deviceId: 'other' })).toThrow()
  expect(() => register({ ...action, grant: 'bad' })).toThrow()
  expect(request).not.toHaveBeenCalled()
  register(action)
  expect(request).toHaveBeenCalledWith('alerts.register', fields, 5000)
})

test('cancellation sends only a valid receipt and local posts identify their chat', () => {
  const proof = 'a'.repeat(43)
  expect(() =>
    actions['push.unregister']!({ type: 'push.unregister', owner: 'computer', proof: 'bad' }),
  ).toThrow()
  actions['push.unregister']!({ type: 'push.unregister', owner: 'computer', proof })
  expect(request).toHaveBeenLastCalledWith('alerts.unregister', { proof }, 3000)
  actions['push.local']!({ type: 'push.local', owner: 'computer', chat: 'chat', kind: 'failed' })
  expect(request).toHaveBeenLastCalledWith('alerts.local', { chat: 'chat', kind: 'failed' }, 3000)
})
