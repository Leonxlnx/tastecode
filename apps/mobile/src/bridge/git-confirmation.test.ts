import { expect, vi, it } from 'vitest'
import { actions } from './git'
const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../state/app', () => ({
  projects: {
    state: { get: () => ({ projects: [{ path: 'p', sessions: [{ id: 't', running: false }] }] }) },
  },
  connection: { status: { get: () => ({ phase: 'open' }) }, request },
}))
it('refuses an amend with the same branch and count and sends the confirmed id on a fresh push', async () => {
  const state = {
    available: true,
    branch: 'fix',
    repository: 'org/repo',
    upstream: 'origin/fix',
    ahead: 1,
    headOid: 'a'.repeat(40),
  }
  const read = async () =>
    (await actions['git.checkout']!({ type: 'git.checkout', threadId: 't' })) as {
      key: string
      destination: string
    }
  const push = async (seen: { key: string; destination: string }) =>
    actions['git.push']!({
      type: 'git.push',
      threadId: 't',
      key: seen.key,
      destination: seen.destination,
    })
  request.mockResolvedValue(state)
  const old = await read()
  state.headOid = 'b'.repeat(40)
  await expect(push(old)).rejects.toThrow('checkout changed')
  expect(request.mock.calls.map(([method]) => method)).not.toContain('workspace.push')
  await push(await read())
  expect(request).toHaveBeenLastCalledWith(
    'workspace.push',
    expect.objectContaining({
      expectedCheckout: expect.objectContaining({ branch: 'fix', headOid: state.headOid }),
    }),
  )
  request.mockResolvedValue({ ...state, headOid: undefined })
  await expect(push(await read())).rejects.toThrow('Update Syntax')
})
