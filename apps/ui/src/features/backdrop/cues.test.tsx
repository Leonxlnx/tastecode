// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const chats = vi.hoisted(() => ({ list: [] as { id: string; working: boolean }[] }))
vi.mock('../../chat/store', () => ({ useChats: () => chats.list }))
vi.mock('../../attention', () => ({
  workingCount: (list: { working: boolean }[]) => list.filter((c) => c.working).length,
}))
const cues = vi.hoisted(() => [] as string[])
vi.mock('./ground-gl', () => ({ cueGround: (cue: string) => cues.push(cue) }))

import { useGroundCues } from './cues'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

function Probe({ on }: { on: boolean }) {
  useGroundCues(on)
  return null
}

describe('the wallpaper answering the app', () => {
  it('sends a wave and a glow when an agent starts, settles when the last one stops', async () => {
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(<Probe on />))
    expect(cues).toEqual([])
    chats.list = [{ id: 'a', working: true }]
    await act(async () => root.render(<Probe on />))
    expect(cues).toEqual(['pulse', 'work'])
    chats.list = [
      { id: 'a', working: true },
      { id: 'b', working: true },
    ]
    await act(async () => root.render(<Probe on />))
    expect(cues).toEqual(['pulse', 'work'])
    chats.list = [{ id: 'a', working: false }]
    await act(async () => root.render(<Probe on />))
    expect(cues).toEqual(['pulse', 'work', 'rest'])
    act(() => root.unmount())
  })

  it('stays quiet while it is off, and picks up a running agent as a glow when it comes on', async () => {
    cues.length = 0
    chats.list = [{ id: 'a', working: true }]
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(<Probe on={false} />))
    expect(cues).toEqual([])
    await act(async () => root.render(<Probe on />))
    expect(cues).toEqual(['work'])
    act(() => root.unmount())
  })
})
