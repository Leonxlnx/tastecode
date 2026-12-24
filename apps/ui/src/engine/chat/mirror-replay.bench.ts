import { bench, describe } from 'vitest'
import type { DomainEvent } from '../core/dev'
import { ChatMirror, type Entry } from './mirror'

const OPTIONS = { iterations: 20, time: 0, warmupIterations: 5, warmupTime: 0 }
const TURNS = 30
const STEPS = 12
const SETUP = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }

function editDiff(path: string, lines: number): string {
  const out = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`]
  for (let hunk = 0; hunk * 20 < lines; hunk += 1) {
    out.push(`@@ -${hunk * 40 + 1},20 +${hunk * 40 + 1},20 @@`)
    for (let line = 0; line < 20; line += 1)
      out.push(`${line % 5 === 0 ? '-' : line % 3 === 0 ? '+' : ' '}  const value${line} = 1`)
  }
  return out.join('\n')
}

/** A chat's log as the server sends it on open: one final event per item, steps of each kind. */
function chatLog(diffLines: number): Entry[] {
  const events: DomainEvent[] = []
  const fileText = 'line of "file" content here\n'.repeat(220)
  for (let turn = 0; turn < TURNS; turn += 1) {
    const turnId = `turn-${turn}`
    const base = { turnId, status: 'completed' as const, createdAt: turn * 1_000 }
    events.push({
      type: 'turn.started',
      turn: { id: turnId, threadId: 'th', status: 'running', createdAt: turn * 1_000 },
    })
    for (let step = 0; step < STEPS; step += 1) {
      const id = `${turnId}-${step}`
      const path = `src/thing-${step}/file-${turn}.ts`
      if (step % 3 === 0)
        events.push({
          type: 'item.completed',
          item: {
            ...base,
            id,
            type: 'command',
            command: 'pnpm test',
            exitCode: 0,
            text: 'ok\n'.repeat(400),
          },
        })
      else if (step % 3 === 1)
        events.push({
          type: 'item.completed',
          item: { ...base, id, type: 'file_change', path, text: editDiff(path, diffLines) },
        })
      else
        events.push({
          type: 'item.completed',
          item: {
            ...base,
            id,
            type: 'tool_call',
            text: `Read\n${JSON.stringify({ file_path: path })}\n${JSON.stringify({ content: [{ type: 'text', text: fileText }] })}`,
          },
        })
    }
    events.push({
      type: 'item.completed',
      item: { ...base, id: `${turnId}-answer`, type: 'message', role: 'assistant', text: 'Done.' },
    })
    events.push({
      type: 'turn.completed',
      turnId,
      status: 'completed',
      completedAt: turn * 1_000 + 900,
    })
  }
  return events.map((event, index) => ({ seq: index + 1, event }))
}

function open(log: Entry[]): void {
  const mirror = new ChatMirror({ cwd: '/Users/someone/work/app', setup: SETUP })
  mirror.replay(log)
  if (mirror.history().items.length === 0) throw new Error('nothing shown')
}

const small = chatLog(60)
const large = chatLog(1_000)

describe(`opening a chat of ${TURNS} turns, ${STEPS} steps each (commands, edits, tool calls)`, () => {
  bench('edits of 60 lines, tool results of 6 KB', () => open(small), OPTIONS)
  bench('edits of 1,000 lines, tool results of 6 KB', () => open(large), OPTIONS)
})
