import { describe, expect, it, vi } from 'vitest'
import { TerminalReader } from './terminal'
import type { ResultOf } from '@harness/contracts'
import type { Connection } from '../link/connection'

function setup(output = 'a😀', outputOffset = 0) {
  const events = new Map<string, (frame: unknown) => void>()
  let gap = () => {}
  const status: ResultOf<'terminal.watch'> = {
    columns: 100,
    rows: 24,
    status: 'running',
    output,
    outputOffset,
    exitCode: null,
  }
  const request = vi.fn(async () => status)
  const link = {
    on(channel: string, handler: (frame: unknown) => void) {
      events.set(channel, handler)
      return () => events.delete(channel)
    },
    onGap(handler: () => void) {
      gap = handler
      return () => {}
    },
    request,
  } as unknown as Connection
  const unwatch = vi.fn()
  const reader = new TerminalReader(link, 'here', 'token', request, unwatch)
  return {
    reader,
    request,
    status,
    events,
    unwatch,
    gap: () => gap(),
    push: (data: string, outputOffset?: number, terminalId = 'here') =>
      events.get('terminal.output')?.({ data, outputOffset, terminalId }),
  }
}

describe('terminal output', () => {
  it('joins pushes racing status once, using UTF-16 offsets', async () => {
    const { reader, push } = setup()
    const first = reader.read(0)
    push('😀b', 1)
    expect(await first).toMatchObject({ data: 'a😀b', offset: 4, reset: false })
    const next = reader.read(4)
    push('ignored', 4, 'elsewhere')
    push('bc', 3)
    expect(await next).toMatchObject({ data: 'c', offset: 5 })
  })

  it('replays only missing output after a disconnect and reports expired history', async () => {
    const { reader, status, gap, push } = setup()
    expect(await reader.read(1)).toMatchObject({ data: '😀', reset: false })
    const next = reader.read(3)
    status.output = 'a😀xyz'
    push('z', 5)
    expect(await next).toMatchObject({ data: 'xyz', offset: 6 })
    status.outputOffset = 100
    status.output = 'new'
    gap()
    expect(await reader.read(6)).toMatchObject({ data: 'new', offset: 103, reset: true })
  })

  it('bounds a slow reader, wakes on exit, and unsubscribes', async () => {
    const { reader, push, events } = setup('')
    await reader.read(0)
    push('x'.repeat(250000), 0)
    const batch = await reader.read(0)
    expect(batch.reset).toBe(true)
    expect(batch.data.length).toBe(200000)
    const end = reader.read(batch.offset)
    events.get('terminal.exit')?.({ terminalId: 'here', exitCode: 23 })
    expect(await end).toMatchObject({ ended: true, exitCode: 23 })
    reader.stop()
    expect(events.size).toBe(0)
  })

  it('drops pending reads on switch, including during recovery', async () => {
    const { reader } = setup()
    const result = reader.read(0)
    reader.stop()
    await expect(result).rejects.toThrow('closed')
  })

  it('delivers size changes without output and releases the subscription once', async () => {
    const { reader, events, unwatch } = setup()
    expect(await reader.read(0)).toMatchObject({ columns: 100, rows: 24 })
    const next = reader.read(3)
    events.get('terminal.size')?.({ terminalId: 'here', columns: 160, rows: 80 })
    expect(await next).toMatchObject({ data: '', columns: 160, rows: 80 })
    reader.stop()
    reader.stop()
    expect(unwatch).toHaveBeenCalledTimes(1)
  })

  it('recovers missing offsets and reports an unknown shell', async () => {
    const { reader, push, status } = setup('')
    await reader.read(0)
    status.status = 'unknown'
    push('unpositioned')
    expect(await reader.read(0)).toMatchObject({ ended: true, missing: true })
  })
})
