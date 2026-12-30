import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  crashLines,
  CrashLog,
  forcedStopReport,
  serverExitReport,
  survivedReport,
} from './crash-log.js'

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'syntax-crash-log-'))
})
afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('the last lines of a stopped server', () => {
  it('keeps the error, its code and its stack, and leaves out ordinary output', () => {
    expect(
      crashLines([
        'listening for phones',
        '        throw new Error(',
        '        ^',
        "Error: EPERM: operation not permitted, open 'E:\\work\\secret plan.docx'",
        '    at Object.openSync (node:fs:573:18)',
        "  code: 'EPERM',",
        '}',
        'Node.js v24.1.0',
      ]),
    ).toEqual([
      "Error: EPERM: operation not permitted, open '…'",
      '    at Object.openSync (node:fs:573:18)',
      "  code: 'EPERM',",
      'Node.js v24.1.0',
    ])
  })

  it('leaves out what an error quotes, which can be part of a message', () => {
    const [line] = crashLines([
      `SyntaxError: Unexpected token 'D', "Dear Anna, "... is not valid JSON`,
    ])
    expect(line).toBe(`SyntaxError: Unexpected token '…', "…"... is not valid JSON`)
  })

  it('reads an apostrophe as part of its word', () => {
    expect(crashLines(["Error: The store can't open, it isn't there"])).toEqual([
      "Error: The store can't open, it isn't there",
    ])
  })

  it('scrubs secrets and home folders, and bounds how much it keeps', () => {
    const lines = crashLines([
      'Error: token=abcdef1234567890 refused for /Users/anna/work',
      ...Array.from({ length: 40 }, (_, at) => `    at frame${at} (server.js:${at}:1)`),
      `Error: ${'x'.repeat(5_000)}`,
    ])
    expect(lines).toHaveLength(20)
    expect(lines.at(-1)!.length).toBeLessThanOrEqual(240)
    const [secret] = crashLines(['Error: token=abcdef1234567890 refused for /Users/anna/work'])
    expect(secret).not.toMatch(/abcdef|anna/)
  })
})

describe('a report about a stopped server', () => {
  const exit = {
    code: 3221225477,
    signal: null,
    ready: true,
    ranForMs: 3 * 60_000,
    stderr: ['FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'],
  }

  it('says how it ended, its memory before and its last errors', () => {
    const text = serverExitReport(exit, {
      build: 'Syntax 0.6.0',
      memory: { at: 1_000, usedMb: 3_900, freeMb: 210, totalMb: 16_000 },
      now: 13_000,
    })
    expect(text).toContain('exit code 3221225477 (0xc0000005), signal none, after 3 min')
    expect(text).toContain('Memory 12 s before: server 3900 MB, free 210 of 16000 MB')
    expect(text).toContain('Syntax 0.6.0')
    expect(text).toContain('heap out of memory')
  })

  it('says so when nothing was measured or written', () => {
    const text = serverExitReport(
      { ...exit, code: null, signal: 'SIGKILL', ready: false, stderr: [] },
      { build: 'Syntax 0.6.0' },
    )
    expect(text).toContain('exit code none, signal SIGKILL')
    expect(text).toContain('before it was ready')
    expect(text).toContain('Memory: not measured yet')
    expect(text).toContain('No errors said')
    expect(text).toContain('Never heard from it')
    expect(text).toContain('Computer did not sleep since the app started')
  })

  const pulse = {
    at: 9_000,
    heapMb: 320,
    heapLimitMb: 4_192,
    pauseMs: 140,
    chats: 4,
    work: 'reading usage',
    asked: 'thread.open',
  }

  it('says what it was doing, and that the computer had just slept', () => {
    const text = serverExitReport(
      { ...exit, pulse },
      { build: 'Syntax 0.6.0', now: 13_000, sleep: { asleepAt: 5_000, awakeAt: 11_000 } },
    )
    expect(text).toContain(
      'Last heard from it 4 s before: heap 320 of 4192 MB, longest pause 140 ms, 4 chats working, at work: reading usage, last asked: thread.open',
    )
    expect(text).toContain('Computer went to sleep 8 s before, woke 2 s before')
  })

  it('tells an end from outside, which leaves no error, from one of its own', () => {
    const silent = serverExitReport({ ...exit, code: 1, stderr: [] }, { build: 'Syntax 0.6.0' })
    expect(silent).toContain('this app did not end it: exit code 1')
    expect(silent).toContain('most likely another program on this computer ended it')
    const own = serverExitReport(
      { ...exit, code: 1, stderr: ['Error: write EPIPE'] },
      { build: 'Syntax 0.6.0' },
    )
    expect(own).toContain('Error: write EPIPE')
    expect(own).not.toContain('another program')
  })

  it('says when this app ended it itself', () => {
    const text = forcedStopReport(pulse, { build: 'Syntax 0.6.0', now: 13_000 })
    expect(text).toContain('This app was closing and ended the core server by force')
    expect(text).toContain('Last heard from it 4 s before')
  })

  it('keeps what an error said that the server went on after, without what it quotes', () => {
    const text = survivedReport(
      "Error: open 'E:\\work\\secret plan.docx'\n    at pipe (server.js:1:1)\n  code: 'EPIPE'\nplain words",
      'Syntax 0.6.0',
    )
    expect(text).toContain('went on')
    expect(text).toContain("code: 'EPIPE'")
    expect(text).not.toMatch(/secret|plain words/)
  })
})

describe('the crash log', () => {
  it('is on without a setting and appends each crash', async () => {
    const log = new CrashLog(path.join(folder, 'diagnostics', 'text'))
    log.record('server', 'first')
    log.record('window', 'second')
    const text = await readFile(log.file, 'utf8')
    expect(text).toMatch(/\[server\] first\n.*\[window\] second\n$/)
  })

  it('stays small: a full log becomes the previous one', async () => {
    const log = new CrashLog(folder)
    for (let entry = 0; entry < 80; entry++) log.record('server', 'x'.repeat(4_000))
    expect((await stat(log.file)).size).toBeLessThanOrEqual(128 * 1024)
    expect((await stat(path.join(folder, 'crashes.previous.log'))).size).toBeLessThanOrEqual(
      128 * 1024,
    )
  })

  it('has a file to open before the first crash, and keeps the one that is there', async () => {
    const log = new CrashLog(path.join(folder, 'new'))
    expect(await readFile(log.ready(), 'utf8')).toBe('')
    log.record('server', 'kept')
    expect(await readFile(log.ready(), 'utf8')).toContain('kept')
  })
})
