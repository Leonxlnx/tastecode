import { describe, expect, it } from 'vitest'
import { TaskEnds, lastOutput } from './task-ends.js'

function ends(saved?: string) {
  const disk = { value: saved }
  const logs: string[] = []
  const gone = new Set<string>()
  const open = () =>
    new TaskEnds({
      read: () => disk.value,
      write: (value) => void (disk.value = value),
      exists: (threadId) => !gone.has(threadId),
      log: (line) => void logs.push(line),
    })
  return { open, logs, gone, disk }
}
const task = (id: string, threadId = 'th1') => ({
  threadId,
  id,
  description: `run ${id}`,
  startedAt: 1_000,
})

describe('how background tasks ended', () => {
  it('puts what the agent said together with the end, whichever came first', () => {
    const { open } = ends()
    const known = open()
    expect(known.told('th1', { id: 'b1', how: 'failed', exitCode: 1 }, true)).toBeUndefined()
    const failed = { ...task('b1'), endedAt: 5_000, how: 'failed', exitCode: 1 }
    expect(known.ended(task('b1'), 5_000)).toEqual(failed)
    expect(known.told('th1', { id: 'b1', output: 'boom\n' }, false)).toEqual({
      ...failed,
      output: 'boom',
    })
    // Said twice it is no news, and neither is a task nobody knows.
    expect(known.told('th1', { id: 'b1', output: 'boom\n' }, false)).toBeUndefined()
    expect(known.told('th1', { id: 'b9', how: 'failed' }, false)).toBeUndefined()
    expect(known.told('th2', { id: 'b1', how: 'done' }, false)).toBeUndefined()

    // Nobody said how this one went, and so nobody hears that it went well.
    expect(known.ended(task('b2'), 6_000)).toEqual({ ...task('b2'), endedAt: 6_000 })
  })

  it('takes back what the agent no longer knows', () => {
    const known = ends().open()
    known.told('th1', { id: 'b1', how: 'done' }, true)
    known.told('th1', { id: 'b1', how: 'unknown' }, true)
    expect(known.ended(task('b1'), 5_000)).toEqual({ ...task('b1'), endedAt: 5_000 })
  })

  it('calls one that was stopped so, whatever its agent makes of the kill', () => {
    const known = ends().open()
    known.stopAsked('th1', 'b1', true)
    known.told('th1', { id: 'b1', how: 'failed', exitCode: 137 }, true)
    const stopped = { ...task('b1'), endedAt: 5_000, how: 'stopped' }
    expect(known.ended(task('b1'), 5_000)).toEqual(stopped)
    expect(known.told('th1', { id: 'b1', how: 'failed', exitCode: 137 }, false)).toBeUndefined()

    // The Stop failed, and it ended by itself later.
    known.stopAsked('th1', 'b2', true)
    known.stopAsked('th1', 'b2', false)
    expect(known.ended(task('b2'), 5_000)).not.toHaveProperty('how')
  })

  it('keeps the last ends for the next start, without those of deleted chats', () => {
    const { open, gone, disk } = ends()
    const first = open()
    for (let at = 0; at < 60; at++) first.ended(task(`b${at}`, at % 2 ? 'th1' : 'th2'), at)
    first.told('th1', { id: 'b59', how: 'failed', exitCode: 2, output: 'no such file' }, false)
    const second = open()
    expect(second.list()).toEqual(first.list())
    expect(second.list()).toHaveLength(50)
    expect(second.list().at(-1)).toMatchObject({ how: 'failed', exitCode: 2 })
    second.forget('th2')
    expect(
      open()
        .list()
        .every((one) => one.threadId === 'th1'),
    ).toBe(true)
    gone.add('th1')
    expect(open().list()).toEqual([])
    expect(disk.value).toBe('[]')
  })

  it('forgets an end once a task by that name runs again', () => {
    const known = ends().open()
    known.ended(task('b1'), 5_000)
    known.runs('th1', 'b1')
    expect(known.list()).toEqual([])
  })

  it('starts empty where the saved ends cannot be read', () => {
    const { open, logs } = ends('[{"id":3}]')
    expect(open().list()).toEqual([])
    expect(logs).toHaveLength(1)
  })

  it('keeps the last whole lines of a long output', () => {
    const log = Array.from({ length: 900 }, (_, at) => `line ${at}`).join('\n')
    const kept = lastOutput(`${log}\n\n`)!
    expect(kept.split('\n')).toHaveLength(40)
    expect(kept.endsWith('line 899')).toBe(true)
    const wide = lastOutput(`${'a'.repeat(1_500)}\n${'b'.repeat(1_500)}`)
    expect(wide).toBe('b'.repeat(1_500))
    expect(lastOutput('😀'.repeat(1_500) + 'x')!.length).toBeLessThanOrEqual(2_000)
    expect(lastOutput('😀'.repeat(1_500) + 'x')!.startsWith('😀')).toBe(true)
    expect(lastOutput('  \n')).toBeUndefined()
  })
})
