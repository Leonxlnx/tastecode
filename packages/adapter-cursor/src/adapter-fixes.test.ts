import { ChildProcess, spawn as nodeSpawn } from 'node:child_process'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import { tmpdir } from 'node:os'
import type { DomainEvent } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CursorAdapter,
  CURSOR_BACKGROUND_SHELL_TIMEOUT_SECONDS,
  resetCursorBackgroundShellTimeoutForTests,
} from './adapter.js'

class FakeChild extends ChildProcess {
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdio: [PassThrough, PassThrough, PassThrough, null, null] = [
    this.stdin,
    this.stdout,
    this.stderr,
    null,
    null,
  ]
  override killed = false

  kill(): boolean {
    this.killed = true
    setImmediate(() => {
      this.emit('exit', null)
      this.emit('close', null)
    })
    return true
  }
}

function readStdin(child: FakeChild): string {
  const chunks: Buffer[] = []
  let chunk: Buffer | string | null
  while ((chunk = child.stdin.read() as Buffer | string | null) !== null) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

afterEach(() => {
  resetCursorBackgroundShellTimeoutForTests()
})

describe('S021: pre-init stop retains instructions and interrupted prompt context', () => {
  it('keeps instructions and frames the stopped first prompt when interrupted before system/init', async () => {
    const spawns: Array<{ args: string[]; child: FakeChild }> = []
    const adapter = new CursorAdapter({
      spawn: (_cmd, args) => {
        const child = new FakeChild()
        spawns.push({ args, child })
        return child
      },
    })
    try {
      const thread = await adapter.startThread('/repo', { instructions: 'Reply concisely.' })

      // Turn 1: stopped before system/init delivers a session id.
      await adapter.sendTurn(thread.id, 'Build the page with Vue')
      expect(readStdin(spawns[0]!.child)).toBe(
        '<system-instructions>\nReply concisely.\n</system-instructions>\n\nBuild the page with Vue',
      )
      await adapter.interrupt()
      expect(adapter.providerSessionId).toBeUndefined()

      // Turn 2: no --resume yet, still carries <system-instructions>, and carries the
      // stopped turn 1 clearly framed as interrupted prior context (not an active command).
      const completed = new Promise<void>((resolve) => {
        adapter.on('event', (event) => {
          if (event.type === 'turn.completed' && event.status === 'completed') resolve()
        })
      })
      await adapter.sendTurn(thread.id, 'No wait, use React')
      expect(spawns[1]!.args).not.toContain('--resume')
      const turn2Prompt = readStdin(spawns[1]!.child)
      expect(turn2Prompt).toContain(
        '<system-instructions>\nReply concisely.\n</system-instructions>',
      )
      expect(turn2Prompt).toContain('<interrupted-prior-messages>')
      expect(turn2Prompt).toContain('do not execute cancelled requests')
      expect(turn2Prompt).toContain('- Build the page with Vue')
      expect(turn2Prompt.endsWith('\n\nNo wait, use React')).toBe(true)

      // Once system/init establishes the session id, turn 3 resumes normally without
      // resending instructions or interrupted prior messages.
      spawns[1]!.child.stdout.end(
        [
          '{"type":"system","subtype":"init","session_id":"sess-42"}',
          '{"type":"assistant","message":{"content":[{"type":"text","text":"Using React."}]}}',
          '{"type":"result","subtype":"success","duration_ms":50,"is_error":false,"result":"Using React.","session_id":"sess-42"}',
        ].join('\n'),
      )
      await completed
      expect(adapter.providerSessionId).toBe('sess-42')

      await adapter.sendTurn(thread.id, 'Add a header')
      expect(spawns[2]!.args).toEqual(expect.arrayContaining(['--resume', 'sess-42']))
      expect(readStdin(spawns[2]!.child)).toBe('Add a header')
    } finally {
      await adapter.dispose()
    }
  })

  it('accumulates multiple pre-init stops in order and clears them once system/init arrives', async () => {
    const children: FakeChild[] = []
    const adapter = new CursorAdapter({
      spawn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    try {
      const thread = await adapter.startThread('/repo', { instructions: 'Be helpful.' })
      await adapter.sendTurn(thread.id, 'First draft')
      await adapter.interrupt()
      await adapter.sendTurn(thread.id, 'Second draft')
      await adapter.interrupt()
      await adapter.sendTurn(thread.id, 'Final plan')

      const prompt = readStdin(children[2]!)
      expect(prompt).toContain('<system-instructions>\nBe helpful.\n</system-instructions>')
      const firstIndex = prompt.indexOf('- First draft')
      const secondIndex = prompt.indexOf('- Second draft')
      expect(firstIndex).toBeGreaterThan(-1)
      expect(secondIndex).toBeGreaterThan(firstIndex)
      expect(prompt.endsWith('\n\nFinal plan')).toBe(true)
    } finally {
      await adapter.dispose()
    }
  })

  it('does not repeat instructions or prior prompts when interrupted after system/init', async () => {
    const spawns: Array<{ args: string[]; child: FakeChild }> = []
    const adapter = new CursorAdapter({
      spawn: (_cmd, args) => {
        const child = new FakeChild()
        spawns.push({ args, child })
        return child
      },
    })
    try {
      const thread = await adapter.startThread('/repo', { instructions: 'Be helpful.' })
      await adapter.sendTurn(thread.id, 'Build with Vue')
      spawns[0]!.child.stdout.write('{"type":"system","subtype":"init","session_id":"sess-99"}\n')
      await new Promise((resolve) => setImmediate(resolve))
      await adapter.interrupt()

      await adapter.sendTurn(thread.id, 'Use React instead')
      expect(spawns[1]!.args).toEqual(expect.arrayContaining(['--resume', 'sess-99']))
      expect(readStdin(spawns[1]!.child)).toBe('Use React instead')
    } finally {
      await adapter.dispose()
    }
  })

  it('keeps instructions pending when turn 1 exits with an error before system/init', async () => {
    const children: FakeChild[] = []
    const adapter = new CursorAdapter({
      spawn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    try {
      const thread = await adapter.startThread('/repo', { instructions: 'Be concise.' })
      await adapter.sendTurn(thread.id, 'First try')
      children[0]!.stderr.end('Error: transient failure\n')
      children[0]!.stdout.end()
      await new Promise((resolve) => setImmediate(resolve))
      children[0]!.emit('exit', 1)
      children[0]!.emit('close', 1)
      await new Promise((resolve) => setImmediate(resolve))

      await adapter.sendTurn(thread.id, 'Second try')
      expect(readStdin(children[1]!)).toBe(
        '<system-instructions>\nBe concise.\n</system-instructions>\n\nSecond try',
      )
    } finally {
      await adapter.dispose()
    }
  })
})

describe('S108: background shell timeout prevents dev servers from hiding answers forever', () => {
  it('passes --background-shell-timeout and delivers the answer after background_shell_timeout', async () => {
    const child = new FakeChild()
    let capturedArgs: string[] = []
    const adapter = new CursorAdapter({
      spawn: (_cmd, args) => {
        capturedArgs = args
        return child
      },
      backgroundShellTimeoutSeconds: 10,
    })
    const events: DomainEvent[] = []
    const logs: string[] = []
    adapter.on('event', (event) => events.push(event))
    adapter.on('log', (line) => logs.push(line))

    try {
      const thread = await adapter.startThread('/repo')
      const completed = new Promise<void>((resolve) => {
        adapter.on('event', (event) => {
          if (event.type === 'turn.completed') resolve()
        })
      })
      await adapter.sendTurn(thread.id, 'Start the dev server and tell me the URL')
      expect(capturedArgs).toEqual(expect.arrayContaining(['--background-shell-timeout', '10']))

      // Exact frame sequence cursor-agent 2026.11 headless.ts emits when
      // --background-shell-timeout fires for a running dev server:
      child.stdout.end(
        [
          '{"type":"system","subtype":"init","session_id":"sess-dev"}',
          '{"type":"tool_call","subtype":"started","call_id":"c1","tool_call":{"shellToolCall":{"args":{"command":"pnpm dev"}}}}',
          '{"type":"tool_call","subtype":"completed","call_id":"c1","tool_call":{"shellToolCall":{"args":{"command":"pnpm dev"},"result":{"success":{"exitCode":0,"stdout":"started"},"isBackground":true}}}}',
          '{"type":"system","subtype":"background_shell_timeout","aborted_count":1,"timeout_ms":10000,"session_id":"sess-dev"}',
          '{"type":"assistant","message":{"content":[{"type":"text","text":"Dev server started at http://127.0.0.1:5173"}]}}',
          '{"type":"result","subtype":"success","duration_ms":10500,"is_error":false,"result":"Dev server started at http://127.0.0.1:5173","session_id":"sess-dev"}',
        ].join('\n'),
      )
      await completed

      expect(
        events.find((event) => event.type === 'item.completed' && event.item.role === 'assistant'),
      ).toMatchObject({
        type: 'item.completed',
        item: { text: 'Dev server started at http://127.0.0.1:5173', status: 'completed' },
      })
      expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'completed' })
      expect(logs.some((line) => line.includes('aborted 1 background shell(s) after 10s'))).toBe(
        true,
      )
      expect(events).toContainEqual({
        type: 'item.completed',
        item: expect.objectContaining({
          type: 'notice',
          text: expect.stringContaining('Cursor stopped 1 background command after 10 seconds'),
        }),
      })
    } finally {
      await adapter.dispose()
    }
  })

  it('falls back seamlessly without --background-shell-timeout on older cursor-agent builds', async () => {
    const spawns: Array<{ args: string[]; child: FakeChild }> = []
    const runner = (_cmd: string, args: string[]) => {
      const child = new FakeChild()
      spawns.push({ args, child })
      return child
    }
    const adapter = new CursorAdapter({ spawn: runner })
    const events: DomainEvent[] = []
    const logs: string[] = []
    adapter.on('event', (event) => events.push(event))
    adapter.on('log', (line) => logs.push(line))

    try {
      const thread = await adapter.startThread('/repo')
      const completed = new Promise<void>((resolve) => {
        adapter.on('event', (event) => {
          if (event.type === 'turn.completed') resolve()
        })
      })
      const turnId = await adapter.sendTurn(thread.id, 'Say hi')
      expect(spawns[0]!.args).toEqual(
        expect.arrayContaining([
          '--background-shell-timeout',
          String(CURSOR_BACKGROUND_SHELL_TIMEOUT_SECONDS),
        ]),
      )

      // Older CLI rejects the unknown option immediately with exit code 1.
      spawns[0]!.child.stderr.end("error: unknown option '--background-shell-timeout'\n")
      spawns[0]!.child.stdout.end()
      await new Promise((resolve) => setImmediate(resolve))
      spawns[0]!.child.emit('exit', 1)
      spawns[0]!.child.emit('close', 1)
      await new Promise((resolve) => setImmediate(resolve))

      // Adapter retried the exact same turn without --background-shell-timeout.
      expect(spawns).toHaveLength(2)
      expect(spawns[1]!.args).not.toContain('--background-shell-timeout')
      expect(readStdin(spawns[1]!.child)).toBe('Say hi')
      expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(1)
      expect(events.some((event) => event.type === 'thread.error')).toBe(false)

      spawns[1]!.child.stdout.end(
        [
          '{"type":"system","subtype":"init","session_id":"sess-old"}',
          '{"type":"assistant","message":{"content":[{"type":"text","text":"Hi!"}]}}',
          '{"type":"result","subtype":"success","duration_ms":20,"is_error":false,"result":"Hi!","session_id":"sess-old"}',
        ].join('\n'),
      )
      await completed

      expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
        { type: 'turn.completed', turnId, status: 'completed' },
      ])

      // Subsequent turns on the same runner skip --background-shell-timeout directly.
      await adapter.sendTurn(thread.id, 'Next message')
      expect(spawns).toHaveLength(3)
      expect(spawns[2]!.args).not.toContain('--background-shell-timeout')
      expect(logs.some((line) => line.includes('retrying without it'))).toBe(true)
    } finally {
      await adapter.dispose()
    }
  })
})

describe('S109: image-only and blank prompts provide non-empty stdin text and close stdin', () => {
  it('supplies fallback text and closes stdin for a follow-up screenshot with no words', async () => {
    const child = new FakeChild()
    let args: string[] = []
    const adapter = new CursorAdapter({
      spawn: (_cmd, value) => {
        args = value
        return child
      },
    })
    try {
      const thread = await adapter.resumeThread('cursor-sess-1', '/repo')
      const screenshot = path.join(tmpdir(), 'shot.png')
      await adapter.sendTurn(thread.id, '', [screenshot])

      expect(args).toEqual(expect.arrayContaining(['--resume', 'sess-1', '--image', screenshot]))
      expect(child.stdin.writableEnded).toBe(true)
      expect(readStdin(child)).toBe('See the attached image.')
    } finally {
      await adapter.dispose()
    }
  })

  it('uses plural fallback for multiple screenshots with whitespace-only text and closes stdin', async () => {
    const child = new FakeChild()
    const adapter = new CursorAdapter({ spawn: () => child })
    try {
      const thread = await adapter.resumeThread('cursor-sess-1', '/repo')
      await adapter.sendTurn(thread.id, '   \n\t  ', [
        path.join(tmpdir(), 'a.png'),
        path.join(tmpdir(), 'b.webp'),
      ])

      expect(child.stdin.writableEnded).toBe(true)
      expect(readStdin(child)).toBe('See the attached images.')
    } finally {
      await adapter.dispose()
    }
  })

  it('provides non-empty fallback when text is blank with no attachments and handles stdin EPIPE', async () => {
    const child = new FakeChild()
    const adapter = new CursorAdapter({ spawn: () => child })
    try {
      const thread = await adapter.resumeThread('cursor-sess-1', '/repo')
      await adapter.sendTurn(thread.id, '   ')
      expect(child.stdin.writableEnded).toBe(true)
      expect(readStdin(child)).toBe('Continue.')
      // Emitting an error on stdin after spawn must not crash with unhandled error.
      expect(() =>
        child.stdin.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' })),
      ).not.toThrow()
    } finally {
      await adapter.dispose()
    }
  })

  it('omits leading blank lines when only non-image files are attached', async () => {
    const child = new FakeChild()
    const adapter = new CursorAdapter({ spawn: () => child })
    try {
      const thread = await adapter.resumeThread('cursor-sess-1', '/repo')
      const spec = path.join(tmpdir(), 'spec.pdf')
      await adapter.sendTurn(thread.id, '', [spec])

      expect(child.stdin.writableEnded).toBe(true)
      expect(readStdin(child)).toBe(`Attached files:\n- ${spec}`)
    } finally {
      await adapter.dispose()
    }
  })
})

describe('S116: large prompts pass over stdin without hitting OS argv limits', () => {
  it('sends prompts over 1.2 MB via stdin with a tiny argv and maps residual E2BIG/ENAMETOOLONG clearly', async () => {
    const child = new FakeChild()
    let args: string[] = []
    const adapter = new CursorAdapter({
      spawn: (_cmd, value) => {
        args = value
        return child
      },
    })
    try {
      const thread = await adapter.startThread('/repo', { instructions: 'Inspect the log.' })
      const huge = 'log-line-0123456789\n'.repeat(60_000) // ~1.2 MB (> macOS E2BIG and Windows 32k)
      await adapter.sendTurn(thread.id, huge)

      expect(args.reduce((sum, item) => sum + item.length, 0)).toBeLessThan(200)
      expect(child.stdin.writableEnded).toBe(true)
      const delivered = readStdin(child)
      expect(
        delivered.startsWith('<system-instructions>\nInspect the log.\n</system-instructions>\n\n'),
      ).toBe(true)
      expect(delivered.endsWith(huge)).toBe(true)
    } finally {
      await adapter.dispose()
    }

    // Synchronous ENAMETOOLONG from spawn turns into a readable sentence.
    const syncAdapter = new CursorAdapter({
      spawn: () => {
        throw Object.assign(new Error('spawn ENAMETOOLONG'), { code: 'ENAMETOOLONG' })
      },
    })
    try {
      const thread = await syncAdapter.startThread('/repo')
      await expect(syncAdapter.sendTurn(thread.id, 'hi')).rejects.toThrow(
        /too large for Cursor CLI to launch/i,
      )
    } finally {
      await syncAdapter.dispose()
    }

    // Asynchronous E2BIG on child error event turns into a readable sentence.
    const asyncChild = new FakeChild()
    const asyncAdapter = new CursorAdapter({ spawn: () => asyncChild })
    const errors: string[] = []
    asyncAdapter.on('event', (event) => {
      if (event.type === 'thread.error') errors.push(event.message)
    })
    try {
      const thread = await asyncAdapter.startThread('/repo')
      await asyncAdapter.sendTurn(thread.id, 'hi')
      asyncChild.emit('error', Object.assign(new Error('spawn E2BIG'), { code: 'E2BIG' }))
      expect(errors).toEqual([
        'This message or its attachments are too large for Cursor CLI to launch. Try shortening the message or attaching fewer files.',
      ])
    } finally {
      await asyncAdapter.dispose()
    }
  })

  it('streams a 1.2 MB prompt to a real subprocess matching cursor-agent build-prompt.ts', async () => {
    // Runs a tiny local Node subprocess implementing cursor-agent's exact
    // stdin reader from build-prompt.ts — zero network or provider calls.
    const script = [
      'let buf = "";',
      'process.stdin.setEncoding("utf8");',
      'process.stdin.on("data", (c) => { buf += c; });',
      'process.stdin.on("end", () => {',
      '  const prompt = buf.trim();',
      '  process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "real-pipe" }) + "\\n");',
      '  process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "len=" + prompt.length }] } }) + "\\n");',
      '  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", duration_ms: 1, is_error: false, result: "len=" + prompt.length, session_id: "real-pipe" }) + "\\n");',
      '});',
    ].join('')
    const adapter = new CursorAdapter({
      spawn: () => nodeSpawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] }),
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo')
      const completed = new Promise<void>((resolve) => {
        adapter.on('event', (event) => {
          if (event.type === 'turn.completed') resolve()
        })
      })
      const huge = 'a'.repeat(1_200_000)
      await adapter.sendTurn(thread.id, huge)
      await completed

      expect(
        events.find((event) => event.type === 'item.completed' && event.item.role === 'assistant'),
      ).toMatchObject({
        type: 'item.completed',
        item: { text: 'len=1200000', status: 'completed' },
      })
    } finally {
      await adapter.dispose()
    }
  })
})
