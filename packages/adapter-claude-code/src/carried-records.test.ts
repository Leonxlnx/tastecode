import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyRecords, recordCarrier } from './carried-records.js'

const disk = vi.hoisted(() => ({ writesUntilFull: Infinity }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const open = async (...args: Parameters<typeof real.open>): Promise<FileHandle> => {
    const handle = await real.open(...args)
    const append = handle.appendFile.bind(handle)
    handle.appendFile = async (...data: Parameters<FileHandle['appendFile']>) => {
      if (disk.writesUntilFull-- > 0) return append(...data)
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    }
    return handle
  }
  return { ...real, open }
})

const SOURCE = 'dd489c1a-1b5d-4392-b663-d5525ee8196f'
const COPY = '9628ea7a-1922-4f86-a6a1-a11beeee1e98'
const carry = recordCarrier(SOURCE, COPY)

const dirs: string[] = []
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'harness-claude-records-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  disk.writesUntilFull = Infinity
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const carried = (line: string) => Buffer.concat([...carry(Buffer.from(line))]).toString('utf8')
const user = (uuid: string, text = uuid) => ({
  type: 'user',
  message: { role: 'user', content: text },
  uuid,
  sessionId: SOURCE,
})
const lines = (...records: object[]) =>
  records.map((record) => `${JSON.stringify(record)}\n`).join('')
const soon = (ms = 1_000) => performance.now() + ms

describe('rewriting a saved record for the session it is copied into', () => {
  it.each([
    ['an answer', { type: 'assistant', uuid: 'a', message: { content: [] }, sessionId: SOURCE }],
    ['the id before the message', { sessionId: SOURCE, type: 'assistant', message: { a: [1] } }],
    [
      'the id in the middle',
      { a: 'x'.repeat(50), sessionId: SOURCE, b: [{ c: '}]"' }], type: 'user' },
    ],
    ['a title', { type: 'ai-title', aiTitle: 'Codeword', sessionId: SOURCE }],
    [
      'text that quotes the id',
      user('a', `"sessionId":"${SOURCE}" and \\"sessionId\\":\\"${SOURCE}\\"`),
    ],
    [
      'text that ends in backslashes',
      { ...user('a', 'C:\\work\\'), cwd: 'C:\\\\', type: 'assistant' },
    ],
    ['a nested id as well', { ...user('a'), toolUseResult: { sessionId: SOURCE, list: ['{"'] } }],
    ['only a nested id', { type: 'progress', data: { sessionId: SOURCE }, sessionId: COPY }],
    [
      'a nested answer',
      { type: 'progress', data: { message: { type: 'assistant' } }, sessionId: SOURCE },
    ],
    ['a type that is only named', { ...user('a', '"type":"assistant"'), type: 'user' }],
    ['another session', { type: 'assistant', sessionId: COPY }],
    [
      'other alphabets',
      { type: 'assistant', message: 'Grüße \u2028 \u{1f600} "zitiert"', sessionId: SOURCE },
    ],
  ])('names the new session as a whole parse would: %s', (_name, record) => {
    const own = (record as { sessionId: string }).sessionId === SOURCE
    const expected = own
      ? {
          ...record,
          sessionId: COPY,
          ...(record.type === 'assistant' ? { carriedFrom: SOURCE } : {}),
        }
      : record
    expect(carried(JSON.stringify(record))).toBe(JSON.stringify(expected))
  })

  it('leaves an answer carried twice with the session that counts its usage', () => {
    const first = '3f0f6f5e-52a0-4c1b-9d0f-7f1c2b9c1a11'
    const again = { type: 'assistant', sessionId: SOURCE, carriedFrom: first }
    expect(carried(JSON.stringify(again))).toBe(JSON.stringify({ ...again, sessionId: COPY }))
  })

  it('leaves a record a crash cut short as it is', () => {
    const whole = JSON.stringify({ type: 'assistant', sessionId: SOURCE, version: '2.1.306' })
    expect(carried(whole.slice(0, -4))).toBe(whole.slice(0, -4))
  })

  it('does not parse the records it copies', async () => {
    // Parsing a transcript of hundreds of megabytes held the server for every other chat.
    const from = path.join(folder(), 'from.jsonl')
    const to = path.join(folder(), 'to.jsonl')
    writeFileSync(from, lines(user('a'), user('b', '"\\'.repeat(200_000)), user('c')))
    const parse = vi.spyOn(JSON, 'parse')
    try {
      await copyRecords(from, to, carry, { uuid: 'c', deadline: soon() })
      expect(parse).not.toHaveBeenCalled()
    } finally {
      parse.mockRestore()
    }
    expect(readFileSync(to, 'utf8')).toBe(readFileSync(from, 'utf8').replaceAll(SOURCE, COPY))
  })
})

describe('copying records Claude Code may still be writing', () => {
  const place = () => {
    const from = path.join(folder(), 'from.jsonl')
    const to = path.join(folder(), 'to.jsonl')
    const ids = () =>
      readFileSync(to, 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => (JSON.parse(line) as { uuid: string }).uuid)
    return { from, to, ids }
  }

  it('waits for the record that ends the conversation, also while it is half written', async () => {
    const { from, to, ids } = place()
    writeFileSync(from, lines(user('a')))
    const end = lines(user('end'))
    const copying = copyRecords(from, to, carry, { uuid: 'end', deadline: soon(20_000) })
    await new Promise((resolve) => setTimeout(resolve, 60))
    appendFileSync(from, lines(user('b')) + end.slice(0, 80))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(existsSync(to)).toBe(false)
    appendFileSync(from, end.slice(80))
    await copying

    expect(ids()).toEqual(['a', 'b', 'end'])
    expect(readdirSync(path.dirname(to))).toEqual(['to.jsonl'])
  })

  it('takes the end from a streamed block of a record that holds several', async () => {
    const { from, to, ids } = place()
    writeFileSync(from, lines(user('177a1336-6a8a-40f6-beb0-45820443051e')))
    await copyRecords(from, to, carry, {
      uuid: '177a1336-6a8a-40f6-beb0-000000000001',
      deadline: soon(0),
    })
    expect(ids()).toHaveLength(1)
  })

  it('rejects when the end never comes and leaves nothing of the copy', async () => {
    const { from, to } = place()
    // Naming it as a parent, or quoting it, is not having it.
    const saved = lines({ ...user('b', '"uuid":"end"'), parentUuid: 'end' })
    writeFileSync(from, saved)
    await expect(copyRecords(from, to, carry, { uuid: 'end', deadline: soon(80) })).rejects.toThrow(
      'Claude Code has not saved the end of the conversation.',
    )
    expect(readdirSync(path.dirname(to))).toEqual([])
    expect(readFileSync(from, 'utf8')).toBe(saved)
  })

  it('leaves out a last record that is cut, which the next one would be written behind', async () => {
    const { from, to } = place()
    writeFileSync(
      from,
      `${lines(user('a'), user('end'))}${JSON.stringify(user('cut')).slice(0, 40)}`,
    )
    await copyRecords(from, to, carry, { uuid: 'end', deadline: soon() })
    expect(readFileSync(to, 'utf8')).toBe(lines(user('a'), user('end')).replaceAll(SOURCE, COPY))
  })

  it('ends the line of a last record that lacks only its line end', async () => {
    const { from, to } = place()
    writeFileSync(from, lines(user('a'), user('end')).trimEnd())
    await copyRecords(from, to, carry, { uuid: 'end', deadline: soon(0) })
    expect(readFileSync(to, 'utf8')).toBe(lines(user('a'), user('end')).replaceAll(SOURCE, COPY))
  })

  it('rejects when the file lost records it had while it was copied', async () => {
    const { from, to } = place()
    writeFileSync(from, lines(user('a'), user('b')))
    const copying = copyRecords(from, to, carry, { uuid: 'end', deadline: soon(20_000) })
    await new Promise((resolve) => setTimeout(resolve, 60))
    truncateSync(from, 0)
    appendFileSync(from, lines(user('end')))
    await expect(copying).rejects.toThrow('The saved conversation was changed while it was copied.')
    expect(readdirSync(path.dirname(to))).toEqual([])
  })

  it('leaves nothing on a disk that fills up', async () => {
    const { from, to } = place()
    // More than two chunks, so a part is on the disk before the write that fails.
    writeFileSync(from, lines(user('a', 'x'.repeat(1_500_000)), user('b', 'x'.repeat(1_500_000))))
    disk.writesUntilFull = 1
    await expect(copyRecords(from, to, carry)).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(readdirSync(path.dirname(to))).toEqual([])
  })

  it('leaves nothing beside a name it cannot take', async () => {
    const { from, to } = place()
    writeFileSync(from, lines(user('a')))
    mkdirSync(path.join(to, 'taken'), { recursive: true })
    await expect(copyRecords(from, to, carry)).rejects.toThrow()
    expect(readdirSync(path.dirname(to))).toEqual(['to.jsonl'])
  })
})
