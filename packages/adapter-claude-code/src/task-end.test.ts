import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { taskEnd, taskOutput } from './task-end.js'

const notification = (status: string, summary: string) =>
  taskEnd({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'b1',
    status,
    output_file: '/tmp/tasks/b1.output',
    summary,
  })?.end
const updated = (status?: string) =>
  taskEnd({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status } })?.end

describe('the end of a background task as Claude Code tells it', () => {
  it('reads how it ended, and its code from the end of the words alone', () => {
    expect(
      notification('failed', 'Background command "pnpm test" failed with exit code 1'),
    ).toEqual({ id: 'b1', how: 'failed', exitCode: 1 })
    expect(notification('completed', 'Background command "x" completed (exit code 0)')).toEqual({
      id: 'b1',
      how: 'done',
      exitCode: 0,
    })
    expect(
      notification('completed', 'Background command "echo with exit code 3" completed'),
    ).toEqual({ id: 'b1', how: 'done' })
    expect(notification('stopped', 'Background command "x" was stopped')).toEqual({
      id: 'b1',
      how: 'stopped',
    })
  })

  it('claims nothing where Claude does not know or uses a word of its own', () => {
    expect(
      notification(
        'completed',
        'Background command "x" ended (exit code unknown: check its output)',
      ),
    ).toEqual({ id: 'b1', how: 'unknown' })
    expect(notification('vanished', '')).toEqual({ id: 'b1' })
    expect(updated('running')).toBeUndefined()
    expect(updated()).toBeUndefined()
    expect(taskEnd({ type: 'system', subtype: 'task_progress', task_id: 'b1' })).toBeUndefined()
    expect(updated('killed')).toEqual({ id: 'b1', how: 'stopped' })
    expect(updated('failed')).toEqual({ id: 'b1', how: 'failed' })
  })
})

describe('what a background task printed', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  const file = (name: string, text: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'claude-task-'))
    dirs.push(dir)
    writeFileSync(path.join(dir, name), text)
    return path.join(dir, name)
  }

  it('reads the last whole lines of its file', async () => {
    expect(await taskOutput('b1', file('b1.output', 'one\ntwo\n'))).toBe('one\ntwo\n')
    const long = Array.from({ length: 5_000 }, (_, at) => `line ${at}`).join('\n')
    const end = (await taskOutput('b1', file('b1.output', long)))!
    expect(end.length).toBeLessThanOrEqual(16_000)
    expect(end).toMatch(/^line \d+\n/)
    expect(end.endsWith('line 4999')).toBe(true)
  })

  it('leaves out the line Claude Code writes below it, and only there', async () => {
    const read = (text: string) => taskOutput('b1', file('b1.output', text))
    expect(await read('one\ntwo\n[exited with code 0]\n')).toBe('one\ntwo')
    expect(await read('one\r\n[exited with code -1]')).toBe('one')
    expect(await read('[exited with code 3]\n')).toBe('')
    expect(await read('[exited with code 1]\nretried\n')).toBe('[exited with code 1]\nretried\n')
    expect(await read('job [exited with code 1]')).toBe('job [exited with code 1]')
  })

  it('reads nothing but the file of that task', async () => {
    const other = file('notes.txt', 'private')
    expect(await taskOutput('b1', other)).toBeUndefined()
    expect(await taskOutput('b1', path.join(path.dirname(other), 'b1.output'))).toBeUndefined()
    expect(await taskOutput('b1', 'b1.output')).toBeUndefined()
    expect(await taskOutput('b1', '')).toBeUndefined()
    const link = path.join(path.dirname(other), 'b1.output')
    try {
      symlinkSync(other, link)
    } catch {
      return // Windows without the right to make links.
    }
    expect(await taskOutput('b1', link)).toBeUndefined()
  })
})
