import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createClaudeHistorySource } from './history.js'
import { copyClaudeSession } from './session-copy.js'

const SOURCE = 'aa112233-4455-4666-8777-8899aabbccdd'
const COPY = 'bb112233-4455-4666-8777-8899aabbccdd'

const dirs: string[] = []
const folder = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('S080: copyClaudeSession preserves U+2028/U+2029 without readline', () => {
  it('does not rely on node:readline (which splits on U+2028/U+2029 in Node 24)', () => {
    const sourceCode = readFileSync(new URL('./session-copy.ts', import.meta.url), 'utf8')
    expect(sourceCode).not.toMatch(/node:readline/)
    expect(sourceCode).not.toMatch(/\bcreateInterface\b/)
  })

  it('keeps U+2028 and U+2029 records intact, rewrites sessionId, and preserves history chain', async () => {
    const from = folder('harness-claude-s080-from-')
    const to = folder('harness-claude-s080-to-')
    const cwd = folder('harness-claude-s080-cwd-')
    const project = path.join(from, 'projects', '-original')
    mkdirSync(project, { recursive: true })

    const records = [
      {
        parentUuid: null,
        type: 'user',
        uuid: 'u1',
        cwd,
        sessionId: SOURCE,
        timestamp: '2026-11-01T10:00:00.000Z',
        message: { role: 'user', content: 'Remember secret code ALBATROSS.' },
      },
      {
        parentUuid: 'u1',
        type: 'assistant',
        uuid: 'a1',
        cwd,
        sessionId: SOURCE,
        timestamp: '2026-11-01T10:00:01.000Z',
        message: {
          id: 'msg-1',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Noted ALBATROSS.' }],
        },
      },
      {
        parentUuid: 'a1',
        type: 'user',
        uuid: 'u2',
        cwd,
        sessionId: SOURCE,
        timestamp: '2026-11-01T10:00:02.000Z',
        message: {
          role: 'user',
          content: `Pasted line separator:\u2028and paragraph separator:\u2029${'x'.repeat(70_000)}`,
        },
      },
      {
        parentUuid: 'u2',
        type: 'assistant',
        uuid: 'a2',
        cwd,
        sessionId: SOURCE,
        timestamp: '2026-11-01T10:00:03.000Z',
        message: {
          id: 'msg-2',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Reply with\u2028separator and\u2029paragraph.' }],
        },
      },
      {
        parentUuid: 'a2',
        type: 'user',
        uuid: 'u3',
        cwd,
        sessionId: SOURCE,
        timestamp: '2026-11-01T10:00:04.000Z',
        message: { role: 'user', content: 'What was the secret code?' },
      },
      {
        parentUuid: 'u3',
        type: 'assistant',
        uuid: 'a3',
        cwd,
        sessionId: SOURCE,
        timestamp: '2026-11-01T10:00:05.000Z',
        message: {
          id: 'msg-3',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'ALBATROSS.' }],
        },
      },
    ]

    // Use CRLF for one line and LF for the rest to verify both line endings work cleanly.
    const raw =
      `${JSON.stringify(records[0])}\r\n` +
      records
        .slice(1)
        .map((record) => JSON.stringify(record))
        .join('\n') +
      '\n'
    // Sanity check: JSON.stringify emits raw U+2028/U+2029 bytes.
    expect(raw).toContain('\u2028')
    expect(raw).toContain('\u2029')
    writeFileSync(path.join(project, `${SOURCE}.jsonl`), raw, 'utf8')

    const copy = await copyClaudeSession(SOURCE, from, { configDir: to, sessionId: COPY, cwd })
    expect(copy).toBeDefined()

    const copiedText = readFileSync(copy!, 'utf8')
    const copiedLines = copiedText.slice(0, -1).split('\n')
    expect(copiedLines).toHaveLength(records.length)

    const parsed = copiedLines.map((line) => JSON.parse(line) as Record<string, unknown>)
    for (const [index, row] of parsed.entries()) {
      expect(row.sessionId).toBe(COPY)
      expect(row.uuid).toBe(records[index]!.uuid)
      if (row.type === 'assistant') expect(row.carriedFrom).toBe(SOURCE)
    }

    // Reading the copied transcript must keep every message before, at, and after U+2028/U+2029.
    const history = createClaudeHistorySource({ configDir: to })
    const sessions = await history.list()
    expect(sessions).toHaveLength(1)
    const events = await history.read(sessions[0]!)
    const messages = events
      .filter((event) => event.type === 'item.completed' && event.item.type === 'message')
      .map((event) => (event.type === 'item.completed' ? event.item.text : ''))

    expect(messages[0]).toBe('Remember secret code ALBATROSS.')
    expect(messages[1]).toBe('Noted ALBATROSS.')
    expect(messages[2]).toContain('\u2028')
    expect(messages[2]).toContain('\u2029')
    expect(messages[3]).toBe('Reply with\u2028separator and\u2029paragraph.')
    expect(messages[4]).toBe('What was the secret code?')
    expect(messages[5]).toBe('ALBATROSS.')
  })
})
