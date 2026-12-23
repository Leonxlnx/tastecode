import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activeBranch, createPiHistorySource, PI_QUIET_MS } from './history.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pi-history-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const ID = '019fd422-27ae-78ab-a352-87dca39acfe3'

/** A session file as Pi's format 3 writes it, one entry per line, each naming its parent. */
function session(entries: Array<Record<string, unknown>>, id = ID, quietFor = 0) {
  const folder = path.join(root, 'sessions', '--work-site--')
  mkdirSync(folder, { recursive: true })
  const file = path.join(folder, `2026-08-05T22-53-56-014Z_${id}.jsonl`)
  let parent: string | null = null
  const lines = [
    { type: 'session', version: 3, id, timestamp: '2026-08-05T22:53:56.014Z', cwd: '/work/site' },
    ...entries.map((entry, index) => {
      const line = {
        id: `e${index}`,
        parentId: parent,
        timestamp: '2026-08-05T22:54:00.000Z',
        ...entry,
      }
      parent = line.id
      return line
    }),
  ]
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  if (quietFor) {
    const at = (Date.now() - quietFor) / 1000
    utimesSync(file, at, at)
  }
  return file
}

const user = (text: string) => ({
  type: 'message',
  message: { role: 'user', content: [{ type: 'text', text }], timestamp: 1 },
})
const assistant = (content: unknown[], stopReason: string) => ({
  type: 'message',
  message: { role: 'assistant', content, stopReason, timestamp: 2 },
})
const result = (toolCallId: string, text: string, isError = false) => ({
  type: 'message',
  message: {
    role: 'toolResult',
    toolCallId,
    toolName: 'bash',
    content: [{ type: 'text', text }],
    isError,
    timestamp: 3,
  },
})

describe('Pi history', () => {
  it('lists sessions someone wrote in, titled by their first prompt', async () => {
    session([user('<system-instructions>\nBe brief.\n</system-instructions>\nFix the footer')])
    session(
      [{ type: 'model_change', provider: 'openai', modelId: 'x' }],
      '019fd422-27ae-78ab-a352-87dca39acfe4',
    )
    const sessions = await createPiHistorySource({ root }).list()
    expect(sessions.map(({ id, title, workspacePath }) => ({ id, title, workspacePath }))).toEqual([
      { id: ID, title: 'Fix the footer', workspacePath: '/work/site' },
    ])
  })

  it('reads prompts, thinking, commands with their output, edits and replies', async () => {
    session([
      user('Fix the footer'),
      assistant(
        [
          { type: 'thinking', thinking: 'Looking at the footer' },
          { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'rg footer' } },
          {
            type: 'toolCall',
            id: 'c2',
            name: 'edit',
            arguments: { path: '/work/site/footer.css' },
          },
        ],
        'toolUse',
      ),
      result('c1', 'footer.css:3'),
      result('c2', 'Edited', false),
      assistant([{ type: 'text', text: 'Fixed.' }], 'stop'),
    ])
    const source = createPiHistorySource({ root })
    const [listed] = await source.list()
    const events = await source.read(listed!)
    const items = events.flatMap((event) => (event.type === 'item.completed' ? [event.item] : []))
    expect(
      items.map((item) => [item.type, item.role ?? item.command ?? item.path, item.text]),
    ).toEqual([
      ['message', 'user', 'Fix the footer'],
      ['reasoning', undefined, 'Looking at the footer'],
      ['command', 'rg footer', 'footer.css:3'],
      ['file_change', '/work/site/footer.css', 'Edited'],
      ['message', 'assistant', 'Fixed.'],
    ])
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'completed' })
  })

  it('ends a turn still waiting on its tools as interrupted, and a failed one as failed', async () => {
    session([
      user('First'),
      assistant([{ type: 'text', text: 'No' }], 'error'),
      user('Second'),
      assistant(
        [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'sleep 9' } }],
        'toolUse',
      ),
    ])
    const source = createPiHistorySource({ root })
    const [listed] = await source.list()
    const ends = (await source.read(listed!)).flatMap((event) =>
      event.type === 'turn.completed' ? [event.status] : [],
    )
    expect(ends).toEqual(['failed', 'interrupted'])
  })

  it('follows the branch the session is on after a rewind', () => {
    const entries = [
      { type: 'message', id: 'a', parentId: null },
      { type: 'message', id: 'b', parentId: 'a' },
      { type: 'message', id: 'c', parentId: 'a' },
    ]
    expect(activeBranch(entries).map((entry) => entry['id'])).toEqual(['a', 'c'])
  })

  it('runs while its last turn is open and Pi keeps writing', async () => {
    session([
      user('Go'),
      assistant([{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }], 'toolUse'),
    ])
    const quiet = '019fd422-27ae-78ab-a352-87dca39acfe5'
    session(
      [
        user('Go'),
        assistant([{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }], 'toolUse'),
      ],
      quiet,
      PI_QUIET_MS + 60_000,
    )
    const done = '019fd422-27ae-78ab-a352-87dca39acfe6'
    session([user('Go'), assistant([{ type: 'text', text: 'Done' }], 'stop')], done)
    const source = createPiHistorySource({ root })
    await source.list()
    expect((await source.live()).map((entry) => entry.id)).toEqual([ID])
  })

  it('lets other work run while it reads a long session', async () => {
    session(
      Array.from({ length: 100 }, () => [
        user('Go'),
        assistant([{ type: 'text', text: 'Done' }], 'stop'),
      ]).flat(),
    )
    const source = createPiHistorySource({ root })
    const [saved] = await source.list()
    // Every look at the clock is a slice later, so each line is a slice of its own.
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1_000))
    const parse = JSON.parse
    let inOneGo = 0
    let longest = 0
    vi.spyOn(JSON, 'parse').mockImplementation((value, reviver) => {
      longest = Math.max(longest, ++inOneGo)
      return parse(value, reviver)
    })
    let reading = true
    const otherWork = () => {
      inOneGo = 0
      if (reading) setImmediate(otherWork)
    }
    setImmediate(otherWork)
    const events = await source.read(saved!).finally(() => {
      reading = false
      vi.restoreAllMocks()
    })
    expect(events.filter((event) => event.type === 'item.completed')).toHaveLength(200)
    expect(longest).toBeLessThan(10)
  })

  it('resolves a chat TasteCode ran through Pi to its session', () => {
    expect(createPiHistorySource({ root }).resolveSessionId?.(`pi-${ID}`)).toBe(ID)
  })
})
