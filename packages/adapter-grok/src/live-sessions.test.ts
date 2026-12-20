import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderHistorySession } from '@harness/contracts'
import {
  GROK_QUIET_MS,
  lastTurnOpen,
  liveGrokSessions,
  type GrokLiveCache,
} from './live-sessions.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const update = (sessionUpdate: string) =>
  JSON.stringify({ timestamp: 1, method: 'session/update', params: { update: { sessionUpdate } } })

describe("a Grok session's last turn", () => {
  it('is open from its prompt until turn_completed', () => {
    expect(lastTurnOpen([update('user_message_chunk')])).toBe(true)
    expect(lastTurnOpen([update('user_message_chunk'), update('tool_call')])).toBe(true)
    expect(
      lastTurnOpen([
        update('user_message_chunk'),
        update('agent_message_chunk'),
        update('turn_completed'),
      ]),
    ).toBe(false)
    expect(lastTurnOpen([update('turn_completed'), update('user_message_chunk')])).toBe(true)
    expect(lastTurnOpen([])).toBe(false)
  })
})

describe('Grok sessions running now', () => {
  it('are listed sessions written recently with an open turn', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'grok-live-'))
    roots.push(root)
    const now = Date.now()
    const session = (id: string, lines: string[], quietFor = 0): ProviderHistorySession => {
      const locator = path.join(root, id)
      mkdirSync(locator)
      const file = path.join(locator, 'updates.jsonl')
      writeFileSync(file, `${lines.join('\n')}\n`)
      if (quietFor) utimesSync(file, (now - quietFor) / 1000, (now - quietFor) / 1000)
      return {
        id,
        workspacePath: root,
        title: id,
        createdAt: now,
        updatedAt: now,
        revision: '1',
        locator,
      }
    }
    const sessions = [
      session('running', [update('user_message_chunk'), update('agent_message_chunk')]),
      session('done', [update('user_message_chunk'), update('turn_completed')]),
      session('quiet', [update('user_message_chunk')], GROK_QUIET_MS + 60_000),
    ]
    const cache: GrokLiveCache = new Map()
    const live = await liveGrokSessions(sessions, cache, now)
    expect(live.map((entry) => entry.id)).toEqual(['running'])
  })
})
