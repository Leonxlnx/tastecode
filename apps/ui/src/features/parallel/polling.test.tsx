// @vitest-environment happy-dom
import type { ClientMessage, HostMessage, ParallelGroup } from '@yolren/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POLL_MS, readGroups, shownGroups, useRunGroups } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Asked = { message: Extract<ClientMessage, { type: 'parallel.list' }>; answer: Answer }
type Answer = (groups: ParallelGroup[], error?: string) => Promise<void>
const asked = vi.hoisted(() => [] as unknown[]) as Asked[]
vi.mock('../../host', () => ({
  host: { engine: false },
  request: (make: (id: string) => ClientMessage) =>
    new Promise((resolve) =>
      asked.push({
        message: make('id') as Asked['message'],
        answer: async (groups, error) => {
          await act(async () =>
            resolve({ groups, ...(error ? { error } : {}) } as unknown as HostMessage),
          )
        },
      }),
    ),
}))

const group = (id: string, state: 'working' | 'done', created = 1): ParallelGroup => ({
  id,
  cwd: 'E:/shop',
  prompt: 'Fix the cart',
  created,
  runs: [{ number: 1, chat: `th-${id}`, provider: 'codex', state, checkoutRemoved: false }],
})
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const ids = () => shownGroups().groups.map((one) => `${one.id} ${one.runs[0]!.state}`)

let seen: ReturnType<typeof useRunGroups>
function Pane({ cwd = 'E:/shop' }: { cwd?: string | null }) {
  seen = useRunGroups(cwd, true)
  return null
}

let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  vi.useFakeTimers()
  asked.length = 0
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Pane />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

describe('waiting for parallel runs', () => {
  it('reads again two seconds after an answer, never on top of one still open', async () => {
    expect(asked).toHaveLength(1)
    await asked[0]!.answer([group('new', 'working', 2), group('old', 'done')])
    await wait(POLL_MS)
    expect(asked).toHaveLength(2)
    // A slow computer: ten seconds without an answer start nothing more.
    await wait(10_000)
    expect(asked).toHaveLength(2)
    // Only the group that works was asked for; the finished one stays as it is known.
    expect(asked[1]!.message.groups).toEqual(['new'])
    await asked[1]!.answer([group('newest', 'working', 3), group('new', 'done', 2)])
    expect(ids()).toEqual(['newest working', 'new done', 'old done'])
    await wait(POLL_MS)
    expect(asked[2]!.message.groups).toEqual(['newest'])
    await asked[2]!.answer([group('newest', 'done', 3)])
    // Nothing works any more, so nothing is asked.
    await wait(60_000)
    expect(asked).toHaveLength(3)
  })

  it('says the groups are not known until the first answer, for every folder', async () => {
    await act(async () => root.render(<Pane cwd="E:/new" />))
    expect(seen).toEqual({ cwd: 'E:/new', groups: [], unread: true })
    await asked[1]!.answer([])
    expect(seen).toEqual({ cwd: 'E:/new', groups: [] })
    await act(async () => root.render(<Pane cwd="E:/other" />))
    expect(seen).toEqual({ cwd: 'E:/other', groups: [], unread: true })
    await asked[2]!.answer([], 'Not connected.')
    expect(seen).toEqual({ cwd: 'E:/other', groups: [], error: 'Not connected.' })
    // No folder: there is nothing to read.
    await act(async () => root.render(<Pane cwd={null} />))
    expect(seen.unread).toBeUndefined()
  })

  it('reads on while a run is being kept, until that is over', async () => {
    const keeping: ParallelGroup = { ...group('g', 'done'), keeping: true }
    await asked[0]!.answer([keeping])
    await wait(POLL_MS)
    expect(asked[1]!.message.groups).toEqual(['g'])
    await asked[1]!.answer([{ ...group('g', 'done'), kept: 'th-g' }])
    await wait(60_000)
    expect(asked).toHaveLength(2)
  })

  it('tries again after a failed read, for all the groups', async () => {
    await asked[0]!.answer([], 'Not connected.')
    await wait(POLL_MS)
    expect(asked[1]!.message.groups).toBeUndefined()
    await asked[1]!.answer([group('old', 'done')])
    expect(ids()).toEqual(['old done'])
  })

  it('does not put a late answer for the folder before in place of the one shown', async () => {
    const other = readGroups('E:/other')
    await asked[1]!.answer([])
    await other
    await asked[0]!.answer([group('old', 'done')])
    expect(shownGroups()).toEqual({ cwd: 'E:/other', groups: [] })
  })
})
