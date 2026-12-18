import { describe, expect, it, vi } from 'vitest'
import { CHECK_WORDS, checkLog, jobOf, LINE_CHARS, logTail, type Tail } from './checks'
import type { Tool } from './tools'

const JOB_URL = 'https://github.com/owner/app/actions/runs/41598902266/job/126277628867'

/** A job's log as GitHub's jobs API hands it out (the shape of a captured Actions log): a
    byte-order mark where a step starts, a timestamp on every line, CRLF, terminal colours,
    group markers, and the job's clean-up steps after the error. */
function jobLog(body: string[]): string {
  let second = 0
  const stamp = () => `2026-11-03T07:50:${String(10 + (second++ % 50)).padStart(2, '0')}.6717470Z `
  const lines = [
    '﻿' + stamp() + '##[group]Run pnpm -r test',
    stamp() + '\u001b[36;1mpnpm -r test\u001b[0m',
    stamp() + 'shell: /bin/bash -e {0}',
    stamp() + '##[endgroup]',
    ...body.map((line) => stamp() + line),
    stamp() + '##[error]Process completed with exit code 1.',
    '﻿' + stamp() + 'Post job cleanup.',
    stamp() + '[command]/usr/bin/git version',
    stamp() + 'Cleaning up orphan processes',
  ]
  return lines.join('\r\n') + '\r\n'
}

describe('jobOf: the job a check’s page names', () => {
  it('reads the repository and job of an Actions job’s page', () => {
    expect(jobOf(JOB_URL)).toEqual({ repo: 'owner/app', job: '126277628867' })
    expect(jobOf(`${JOB_URL}?pr=12`)).toEqual({ repo: 'owner/app', job: '126277628867' })
  })

  it('refuses any other page', () => {
    for (const url of [
      'https://github.com/owner/app/actions/runs/41598902266',
      'https://github.com/owner/app/pull/12/checks',
      'https://vercel.com/owner/app/deployments/1',
      'http://github.com/owner/app/actions/runs/1/job/2',
      'https://github.com/../app/actions/runs/1/job/2',
      'https://github.com/owner/app/actions/runs/1/job/2x',
    ])
      expect(jobOf(url), url).toBeNull()
  })
})

describe('logTail: the end of a job’s log as the agent reads it', () => {
  it('ends at the failure, without timestamps, colours, markers or clean-up', () => {
    const tail = logTail(
      jobLog([
        ' FAIL  src/usage-history.test.ts > adds up to a full read',
        'Error: Test timed out in 5000ms.',
        ' Test Files  1 failed | 29 passed (30)',
      ]),
    )
    expect(tail).toBe(
      [
        'Run pnpm -r test',
        'pnpm -r test',
        'shell: /bin/bash -e {0}',
        ' FAIL  src/usage-history.test.ts > adds up to a full read',
        'Error: Test timed out in 5000ms.',
        ' Test Files  1 failed | 29 passed (30)',
        'Error: Process completed with exit code 1.',
      ].join('\n'),
    )
  })

  it('keeps only the last lines, whole, within the character budget', () => {
    const body = Array.from({ length: 200 }, (_, at) => `line ${at}`)
    const lines = logTail(jobLog(body)).split('\n')
    expect(lines).toHaveLength(60)
    expect(lines.at(-2)).toBe('line 199')
    expect(lines.at(-1)).toBe('Error: Process completed with exit code 1.')

    const wide = Array.from({ length: 50 }, (_, at) => `${at} ${'x'.repeat(200)}`)
    const short = logTail(jobLog(wide), 60, 1000)
    expect(short.length).toBeLessThanOrEqual(1000)
    expect(short.split('\n').every((line) => /^(\d+ x+|Error: .*)$/.test(line))).toBe(true)
  })

  it('cuts a very long line, so a reporter’s annotation doesn’t crowd out the rest', () => {
    // Vitest's GitHub reporter prints each failure as one `::error` line of thousands.
    const body = [
      ...Array.from({ length: 40 }, (_, at) => `test: line ${at}`),
      `test: ::error file=src/a.test.ts,title=a > fails::AssertionError${'%0A x'.repeat(2000)}`,
      `test: ::error file=src/b.test.ts,title=b > fails::AssertionError${'%0A y'.repeat(2000)}`,
      'test: Failed',
    ]
    const lines = logTail(jobLog(body)).split('\n')
    expect(lines).toContain('test: line 39')
    const notes = lines.filter((line) => line.includes('::error'))
    expect(notes).toHaveLength(2)
    for (const note of notes) {
      expect(note).toHaveLength(LINE_CHARS)
      expect(note.endsWith('…')).toBe(true)
    }
  })

  it('takes the end of a log with no error mark, and reads gh run view’s prefixed lines', () => {
    expect(logTail('2026-11-03T07:50:45.1Z one\n2026-11-03T07:50:46.1Z two\n')).toBe('one\ntwo')
    const prefixed = [
      'check (windows-latest)\tFormat\t﻿2026-11-03T23:30:41.3464872Z Found 3 errors.',
      'check (windows-latest)\tFormat\t2026-11-03T23:30:44.9598487Z ##[error]Process completed with exit code 1.',
    ].join('\n')
    expect(logTail(prefixed)).toBe('Found 3 errors.\nError: Process completed with exit code 1.')
  })

  it('is empty for an empty log', () => {
    expect(logTail('')).toBe('')
    expect(logTail('\r\n\r\n')).toBe('')
  })
})

describe('checkLog: a failed job’s log through gh', () => {
  const gh: Tool = { file: 'gh', env: {}, shim: false }
  const find = async () => gh

  it('reads the job’s own log from GitHub’s jobs API', async () => {
    const read = vi.fn(async (): Promise<Tail> => ({
      code: 0,
      tail: jobLog(['boom']),
      said: '',
    }))
    const answer = await checkLog(JOB_URL, { find, read })
    expect(read).toHaveBeenCalledExactlyOnceWith(gh, [
      'api',
      'repos/owner/app/actions/jobs/126277628867/logs',
    ])
    expect(answer.text?.split('\n').slice(-2)).toEqual([
      'boom',
      'Error: Process completed with exit code 1.',
    ])
  })

  it('says why there’s no log, in words to show', async () => {
    const read = async (): Promise<Tail> => ({
      code: 1,
      tail: '',
      said: 'gh: HTTP 410: Gone (https://api.github.com/repos/owner/app/actions/jobs/1/logs)\n',
    })
    expect(await checkLog(JOB_URL, { find, read })).toEqual({
      error: 'HTTP 410: Gone (https://api.github.com/repos/owner/app/actions/jobs/1/logs)',
    })
    const late = async (): Promise<Tail> => ({ code: null, tail: '', said: '' })
    expect(await checkLog(JOB_URL, { find, read: late })).toEqual({ error: CHECK_WORDS.noAnswer })
    const empty = async (): Promise<Tail> => ({ code: 0, tail: '\r\n', said: '' })
    expect(await checkLog(JOB_URL, { find, read: empty })).toEqual({ error: CHECK_WORDS.empty })
    expect(await checkLog(JOB_URL, { find: async () => null })).toEqual({
      error: CHECK_WORDS.noGh,
    })
  })

  it('never runs gh for a page that isn’t an Actions job', async () => {
    const lookup = vi.fn(find)
    expect(await checkLog('https://github.com/owner/app/pull/12/checks', { find: lookup })).toEqual(
      { error: CHECK_WORDS.notJob },
    )
    expect(lookup).not.toHaveBeenCalled()
  })
})
