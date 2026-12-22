import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { CODEX_ACTIVE_WRITER_MESSAGE, CodexAdapter, mapCodexError } from './adapter.js'
import { ErrorNotificationSchema } from './schemas.js'

// #2374 #2375 #2395 #2667: Codex lets one process write a thread at a time. Codex 0.163 refused
// another with "thread-store conflict: thread … already has an active writer"; 0.172 reports
// "thread … already has an active writer". The fake holds 'held-thread' open elsewhere for one
// resume; the other writer has let go by the next.
const provider = String.raw`
const { createInterface } = require('node:readline');
let held = 1;
const writerError = (id, threadId) => process.stdout.write(JSON.stringify({ id, error: {
  code: -32603, message: 'thread ' + threadId + ' already has an active writer' } }) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  let result = {};
  if (method === 'thread/resume') {
    if (params.threadId === 'held-thread' && held-- > 0) return writerError(id, params.threadId);
    result = { thread: { id: params.threadId, createdAt: 1700000000 }, model: 'gpt-6-luna' };
  }
  if (method === 'turn/start') {
    if (params.threadId === 'busy-thread') return writerError(id, params.threadId);
    result = { turn: { id: 'next-turn' } };
  }
  process.stdout.write(JSON.stringify({ id, result }) + '\n');
});
`

function adapter(): CodexAdapter {
  return new CodexAdapter({ spawn: () => spawn(process.execPath, ['-e', provider]) })
}

describe('Codex chat held open by another writer', () => {
  it('says the chat is open elsewhere and resumes once the other writer lets go', async () => {
    const codex = adapter()
    try {
      await codex.start()
      const refused = codex.resumeThread('held-thread', process.cwd())
      await expect(refused).rejects.toThrow(CODEX_ACTIVE_WRITER_MESSAGE)
      await expect(refused).rejects.toMatchObject({
        cause: { message: 'thread held-thread already has an active writer' },
      })
      // Not a missing session: the server must not replace the chat's thread with a new one.
      await expect(refused).rejects.not.toMatchObject({ code: 'provider_session_missing' })

      await expect(codex.resumeThread('held-thread', process.cwd())).resolves.toMatchObject({
        id: 'held-thread',
      })
      await expect(codex.sendTurn('held-thread', 'Continue')).resolves.toBe('next-turn')
    } finally {
      await codex.dispose()
    }
  })

  it('says so when Codex refuses the turn itself', async () => {
    const codex = adapter()
    try {
      await codex.start()
      await codex.resumeThread('busy-thread', process.cwd())
      await expect(codex.sendTurn('busy-thread', 'Continue')).rejects.toThrow(
        CODEX_ACTIVE_WRITER_MESSAGE,
      )
    } finally {
      await codex.dispose()
    }
  })

  it('keeps other resume and turn failures as they were', async () => {
    const codex = adapter()
    try {
      await codex.start()
      await expect(codex.resumeThread('saved-thread', process.cwd())).resolves.toMatchObject({
        id: 'saved-thread',
      })
      await expect(codex.sendTurn('saved-thread', 'Continue')).resolves.toBe('next-turn')
    } finally {
      await codex.dispose()
    }
  })

  it('maps a turn error notification about another writer and keeps the rest', () => {
    expect(
      mapCodexError(
        ErrorNotificationSchema.parse({
          threadId: 't1',
          turnId: 'turn-1',
          willRetry: false,
          error: {
            message: 'thread-store conflict: thread t1 already has an active writer',
            codexErrorInfo: null,
            additionalDetails: null,
          },
        }),
      ),
    ).toEqual({ type: 'thread.error', threadId: 't1', message: CODEX_ACTIVE_WRITER_MESSAGE })
    expect(
      mapCodexError(
        ErrorNotificationSchema.parse({
          threadId: 't1',
          turnId: 'turn-1',
          willRetry: false,
          error: { message: 'stream disconnected', codexErrorInfo: null, additionalDetails: null },
        }),
      ),
    ).toEqual({ type: 'thread.error', threadId: 't1', message: 'stream disconnected' })
  })
})
