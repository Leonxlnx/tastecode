import { describe, expect, it, vi } from 'vitest'
import { createListeningNetstat } from './panel'

const netstat = (rows: string[]) =>
  [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address  Foreign Address  State  PID',
    ...rows,
  ].join('\r\n')
const tasklist = (rows: [string, string][]) =>
  rows.map(([image, pid]) => `"${image}","${pid}","Console","1","10.000 K"`).join('\r\n')

function fakeMachine() {
  let now = 0
  let v4 = netstat(['  TCP    127.0.0.1:5173    0.0.0.0:0    LISTENING    100'])
  let tasks = tasklist([
    ['node.exe', '100'],
    ['python.exe', '200'],
  ])
  /** Programs ended before they were done, with what they had printed by then. */
  const cutOff = new Map<string, string>()
  const read = vi.fn(async (file: string, args: string[]) => {
    const cut = cutOff.get(file)
    if (cut !== undefined) return { out: cut, whole: false }
    const out = file === 'tasklist' ? tasks : args.includes('TCPv6') ? netstat([]) : v4
    return { out, whole: true }
  })
  return {
    read,
    cutOff,
    now: () => now,
    advance: (ms: number) => (now += ms),
    listen: (rows: string[]) => (v4 = netstat(rows)),
    processes: (rows: [string, string][]) => (tasks = tasklist(rows)),
    tasklistRuns: () => read.mock.calls.filter(([file]) => file === 'tasklist').length,
  }
}

describe('listening sockets from netstat', () => {
  it('names listening sockets and skips connected ones', async () => {
    const machine = fakeMachine()
    machine.listen([
      '  TCP    127.0.0.1:5173    0.0.0.0:0    LISTENING    100',
      '  TCP    127.0.0.1:50000   127.0.0.1:443    ESTABLISHED    100',
    ])
    const list = createListeningNetstat(machine.read, machine.now)
    expect(await list()).toEqual([{ address: '127.0.0.1:5173', command: 'node' }])
  })

  it('runs tasklist again only for a new listening PID or after a minute', async () => {
    const machine = fakeMachine()
    const list = createListeningNetstat(machine.read, machine.now)
    await list()
    machine.advance(3_000)
    await list()
    expect(machine.tasklistRuns()).toBe(1)

    machine.processes([
      ['node.exe', '100'],
      ['python.exe', '200'],
      ['ruby.exe', '201'],
    ])
    machine.listen([
      '  TCP    127.0.0.1:5173    0.0.0.0:0    LISTENING    100',
      '  TCP    127.0.0.1:8000    0.0.0.0:0    LISTENING    201',
    ])
    machine.advance(3_000)
    expect(await list()).toEqual([
      { address: '127.0.0.1:5173', command: 'node' },
      { address: '127.0.0.1:8000', command: 'ruby' },
    ])
    expect(machine.tasklistRuns()).toBe(2)

    machine.advance(61_000)
    await list()
    expect(machine.tasklistRuns()).toBe(3)
  })

  it('does not rerun tasklist for a PID it could not name', async () => {
    const machine = fakeMachine()
    machine.listen([
      '  TCP    127.0.0.1:5173    0.0.0.0:0    LISTENING    100',
      '  TCP    127.0.0.1:9000    0.0.0.0:0    LISTENING    300',
    ])
    const list = createListeningNetstat(machine.read, machine.now)
    expect(await list()).toContainEqual({ address: '127.0.0.1:9000', command: '' })
    machine.advance(3_000)
    await list()
    expect(machine.tasklistRuns()).toBe(1)
  })

  it('takes a reused PID name from the next tasklist', async () => {
    const machine = fakeMachine()
    const list = createListeningNetstat(machine.read, machine.now)
    await list()
    machine.processes([['vite.exe', '100']])
    machine.advance(61_000)
    expect(await list()).toEqual([{ address: '127.0.0.1:5173', command: 'vite' }])
  })

  it('keeps what it knows when a busy computer cuts tasklist or netstat off', async () => {
    const machine = fakeMachine()
    machine.listen([
      '  TCP    127.0.0.1:5173    0.0.0.0:0    LISTENING    100',
      '  TCP    127.0.0.1:8000    0.0.0.0:0    LISTENING    200',
    ])
    const list = createListeningNetstat(machine.read, machine.now)
    const both = [
      { address: '127.0.0.1:5173', command: 'node' },
      { address: '127.0.0.1:8000', command: 'python' },
    ]
    expect(await list()).toEqual(both)

    machine.advance(61_000)
    machine.cutOff.set('tasklist', tasklist([['node.exe', '100']]))
    expect(await list()).toEqual(both)
    machine.cutOff.set('netstat', netstat([]))
    expect(await list()).toEqual(both)

    // Not taken for the whole list: it looks again at the next ask, not in a minute.
    machine.cutOff.clear()
    machine.processes([['ruby.exe', '100']])
    machine.advance(3_000)
    expect(await list()).toEqual([
      { address: '127.0.0.1:5173', command: 'ruby' },
      { address: '127.0.0.1:8000', command: '' },
    ])
  })

  it('runs one tasklist for all asks that come while it takes its time', async () => {
    const machine = fakeMachine()
    const list = createListeningNetstat(machine.read, machine.now)
    const named = { address: '127.0.0.1:5173', command: 'node' }
    expect(await Promise.all([list(), list(), list()])).toEqual([[named], [named], [named]])
    expect(machine.tasklistRuns()).toBe(1)
  })
})
