import { describe, expect, it } from 'vitest'
import { CursorEventMapper, CursorEventSchema } from './events.js'

/**
 * One call as cursor-agent prints it, from start to end. The outcomes and their fields are
 * the ones its bundle (2026.07.23) declares for each tool, written as protobuf JSON like the
 * captured `writeToolCall` of fixtures/stream.jsonl; no failing call was captured.
 */
function call(tool: string, args: object, result: object) {
  const mapper = new CursorEventMapper('turn-1')
  const [started, ended] = (['started', 'completed'] as const).flatMap((subtype) =>
    mapper.translate(
      CursorEventSchema.parse({
        type: 'tool_call',
        subtype,
        call_id: 'call-1',
        tool_call: { [tool]: { args, ...(subtype === 'completed' ? { result } : {}) } },
      }),
    ),
  )
  if (started?.type !== 'item.started' || ended?.type !== 'item.completed')
    throw new Error('A call starts and ends once')
  return { started: started.item, ended: ended.item }
}

describe('the end of a Cursor tool call', () => {
  const test = { command: 'npm test' }

  it('shows what a command printed and its exit code', () => {
    const { ended } = call('shellToolCall', test, {
      success: { command: 'npm test', exitCode: 0, stdout: '12 passed\n', stderr: 'slow\n' },
      isBackground: false,
    })
    expect(ended).toMatchObject({
      status: 'completed',
      command: 'npm test',
      text: '12 passed\nslow\n',
      exitCode: 0,
    })
    expect(ended).not.toHaveProperty('background')
  })

  it('says of a command that it went on in the background', () => {
    const { ended } = call('shellToolCall', test, {
      success: { command: 'npm test', exitCode: 0, stdout: 'started' },
      isBackground: true,
    })
    expect(ended).toMatchObject({ status: 'completed', background: true })
  })

  it('shows a command that failed as failed, with its output', () => {
    const { ended } = call('shellToolCall', test, {
      failure: { command: 'npm test', exitCode: 1, stdout: '1 failed', stderr: 'at a.ts' },
    })
    expect(ended).toMatchObject({ status: 'failed', text: '1 failed\nat a.ts', exitCode: 1 })
  })

  it.each([
    ['rejected', { command: 'npm test', reason: 'Not in the allowlist' }, 'Not in the allowlist'],
    ['permissionDenied', { command: 'npm test', error: 'Blocked' }, 'Blocked'],
    ['spawnError', { command: 'npm test', error: 'No such folder' }, 'No such folder'],
    ['timeout', { command: 'npm test', timeoutMs: 1000 }, undefined],
  ])('shows a command that ended with %s as failed', (outcome, given, text) => {
    const { ended } = call('shellToolCall', test, { [outcome]: given })
    expect(ended.status).toBe('failed')
    expect(ended.text).toBe(text)
  })

  it('says why an edit failed and keeps a finished one to its file', () => {
    const args = { path: 'a.ts' }
    expect(
      call('editToolCall', args, { writePermissionDenied: { path: 'a.ts', error: 'Read-only' } })
        .ended,
    ).toMatchObject({ type: 'file_change', status: 'failed', path: 'a.ts', text: 'Read-only' })
    const { ended } = call('editToolCall', args, { success: { path: 'a.ts', linesAdded: 1 } })
    expect(ended).toMatchObject({ type: 'file_change', status: 'completed', path: 'a.ts' })
    expect(ended.text).toBeUndefined()
  })

  it('names what any other tool was asked and what it answered', () => {
    const read = call('readToolCall', { path: 'a.ts' }, { success: { content: 'let a = 1' } })
    expect(read.started.text).toBe('readToolCall\n{"path":"a.ts"}')
    expect(read.ended).toMatchObject({
      type: 'tool_call',
      status: 'completed',
      text: 'readToolCall\n{"path":"a.ts"}\nlet a = 1',
    })

    const mcp = (result: object) => call('mcpToolCall', { toolName: 'issues' }, result).ended
    const content = [{ text: { text: 'No access' } }]
    expect(mcp({ success: { content, isError: true } })).toMatchObject({
      status: 'failed',
      text: 'mcpToolCall\n{"toolName":"issues"}\nNo access',
    })
    expect(mcp({ success: { content } }).status).toBe('completed')
    // An outcome that is no failure, and one this adapter doesn't know.
    expect(mcp({ approved: {} }).status).toBe('completed')
    expect(mcp({ someday: {} }).status).toBe('completed')
  })
})
