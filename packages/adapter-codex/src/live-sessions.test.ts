import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CODEX_QUIET_MS,
  lastTurnOpen,
  liveCodexSessions,
  type CodexLiveCache,
} from './live-sessions.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const event = (type: string, turn = 't1', extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'event_msg', payload: { type, turn_id: turn, ...extra } })
const message = JSON.stringify({
  type: 'response_item',
  payload: { type: 'message', role: 'assistant' },
})

describe("a Codex rollout's last turn", () => {
  it('is open from its start until it ends', () => {
    expect(lastTurnOpen([event('task_started'), message])).toBe(true)
    expect(lastTurnOpen([event('task_started'), message, event('task_complete')])).toBe(false)
    expect(lastTurnOpen([event('task_started'), event('turn_aborted')])).toBe(false)
    expect(lastTurnOpen([event('task_started'), event('task_failed')])).toBe(false)
    expect(
      lastTurnOpen([event('task_started'), event('task_complete'), event('task_started', 't2')]),
    ).toBe(true)
  })

  it('is not ended by a turn run inside it', () => {
    const inner = { root_turn_id: 't1' }
    expect(
      lastTurnOpen([
        event('task_started'),
        event('task_started', 'review', inner),
        event('task_complete', 'review', inner),
      ]),
    ).toBe(true)
  })

  it('is under way when the tail holds only its middle', () => {
    expect(lastTurnOpen([message, message])).toBe(true)
    expect(lastTurnOpen([])).toBe(false)
  })
})

describe('Codex sessions running now', () => {
  function rollout(home: string, at: Date, id: string, lines: string[]) {
    const folder = path.join(
      home,
      'sessions',
      String(at.getFullYear()),
      String(at.getMonth() + 1).padStart(2, '0'),
      String(at.getDate()).padStart(2, '0'),
    )
    mkdirSync(folder, { recursive: true })
    const file = path.join(folder, `rollout-2026-11-24T10-00-00-${id}.jsonl`)
    writeFileSync(file, `${lines.join('\n')}\n`)
    return file
  }

  it('are recent rollouts with an open turn, including ones no listing had', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'codex-live-'))
    roots.push(home)
    const now = Date.now()
    const running = '00000000-0000-4000-8000-000000000001'
    const finished = '00000000-0000-4000-8000-000000000002'
    const quiet = '00000000-0000-4000-8000-000000000003'
    rollout(home, new Date(now), running, [event('task_started'), message])
    rollout(home, new Date(now), finished, [event('task_started'), event('task_complete')])
    const old = rollout(home, new Date(now), quiet, [event('task_started'), message])
    const past = (now - CODEX_QUIET_MS - 60_000) / 1000
    utimesSync(old, past, past)
    const cache: CodexLiveCache = new Map()
    const live = await liveCodexSessions(home, [], cache, now)
    expect(live.map((session) => session.id)).toEqual([running])
    expect(live[0]?.fingerprint).toMatch(/^\d+:/)
  })
})
