import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WriteEvent } from './restore-scope.js'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

describe('S043: stacked consecutive restores preserve every earlier undo', () => {
  let root: string
  let dbPath: string
  let store: Store

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'harness-store-stack-'))
    dbPath = path.join(root, 'store.db')
    store = new Store(dbPath)
    store.addThread({ id: 't1', projectPath: root, provider: 'codex', title: 'chat' })
  })

  afterEach(() => {
    store.close()
    rmSync(root, { recursive: true, force: true })
  })

  const userMsg = (id: string, turnId: string, text: string) => ({
    type: 'item.completed' as const,
    item: {
      id,
      turnId,
      type: 'message' as const,
      role: 'user' as const,
      status: 'completed' as const,
      text,
      createdAt: 1,
    },
  })

  it('chains two restores in a row so undoing twice brings back both prompts and checkpoints', () => {
    const seq1 = store.append('t1', userMsg('u1', 'turn-1', 'first'))
    const cp1 = store.addCheckpoint({
      threadId: 't1',
      seq: seq1,
      commit: '1'.repeat(40),
      label: 'second',
    })
    const seq2 = store.append('t1', userMsg('u2', 'turn-2', 'second'))
    const cp2 = store.addCheckpoint({
      threadId: 't1',
      seq: seq2,
      commit: '2'.repeat(40),
      label: 'third',
    })
    store.append('t1', userMsg('u3', 'turn-3', 'third'))

    // First restore: back to before third prompt.
    const undo1 = store.saveRestoreUndo('t1', cp2.seq, 'a'.repeat(40), ['c.txt'], cp2.commit)
    expect(
      store.history('t1').map((e) => (e.event.type === 'item.completed' ? e.event.item.text : '')),
    ).toEqual(['first', 'second'])

    // Second restore immediately after: back to before second prompt.
    const undo2 = store.saveRestoreUndo('t1', cp1.seq, 'b'.repeat(40), ['b.txt'], cp1.commit)
    expect(
      store.history('t1').map((e) => (e.event.type === 'item.completed' ? e.event.item.text : '')),
    ).toEqual(['first'])

    // Both snapshots and saved checkpoints stay protected by checkpointReferences().
    const refs = store.checkpointReferences().find((entry) => entry.threadId === 't1')!.commits
    expect(refs.has('a'.repeat(40))).toBe(true)
    expect(refs.has('b'.repeat(40))).toBe(true)
    expect(refs.has(cp2.commit)).toBe(true)

    // Out-of-order undo of the older token is refused while undo2 is on top.
    expect(store.restoreUndo('t1', undo1)).toBeUndefined()
    expect(() => store.applyRestoreUndo('t1', undo1)).toThrow()

    // Undo newest first (undo2) -> brings back second prompt and exposes undo1 as next token.
    expect(store.restoreUndo('t1', undo2)?.commit).toBe('b'.repeat(40))
    const next = store.applyRestoreUndo('t1', undo2)
    expect(next).toBe(undo1)
    expect(store.hasRestoreUndo('t1')).toBe(true)
    expect(store.latestRestoreUndoToken('t1')).toBe(undo1)
    expect(
      store.history('t1').map((e) => (e.event.type === 'item.completed' ? e.event.item.text : '')),
    ).toEqual(['first', 'second'])

    // Undo again (undo1) -> brings back third prompt and empties the stack.
    expect(store.restoreUndo('t1', undo1)?.commit).toBe('a'.repeat(40))
    const after = store.applyRestoreUndo('t1', undo1)
    expect(after).toBeUndefined()
    expect(store.hasRestoreUndo('t1')).toBe(false)
    expect(
      store.history('t1').map((e) => (e.event.type === 'item.completed' ? e.event.item.text : '')),
    ).toEqual(['first', 'second', 'third'])
    expect(store.checkpoints('t1').map((c) => c.commit)).toEqual([cp1.commit, cp2.commit])
  })

  it('can still be undone after a sub-agent from before it went on', () => {
    const row = (state: 'running' | 'completed') => ({
      type: 'item.completed' as const,
      item: {
        id: 'agent-1',
        turnId: 'turn-1',
        type: 'tool_call' as const,
        status: 'completed' as const,
        subagent: { id: 'a1', state },
        createdAt: 1,
      },
    })
    store.append('t1', userMsg('u1', 'turn-1', 'first'))
    const seq = store.append('t1', row('running'))
    store.append('t1', userMsg('u2', 'turn-2', 'second'))
    const undo = store.saveRestoreUndo('t1', seq, 'a'.repeat(40))

    store.append('t1', row('completed'))
    store.applyRestoreUndo('t1', undo)
    expect(
      store
        .history('t1')
        .flatMap(({ event }) =>
          event.type === 'item.completed' && event.item.role ? [event.item.text] : [],
        ),
    ).toEqual(['first', 'second'])

    const again = store.saveRestoreUndo('t1', seq, 'a'.repeat(40))
    store.append('t1', userMsg('u3', 'turn-3', 'third'))
    expect(() => store.applyRestoreUndo('t1', again)).toThrow('before the session continues')
  })

  it('drops the entire undo stack once the chat continues with a new turn', () => {
    const seq1 = store.append('t1', userMsg('u1', 'turn-1', 'first'))
    const seq2 = store.append('t1', userMsg('u2', 'turn-2', 'second'))
    store.append('t1', userMsg('u3', 'turn-3', 'third'))

    const undo1 = store.saveRestoreUndo('t1', seq2, 'a'.repeat(40))
    const undo2 = store.saveRestoreUndo('t1', seq1, 'b'.repeat(40))

    store.append('t1', {
      type: 'turn.started',
      turn: { id: 'turn-4', threadId: 't1', status: 'running', createdAt: 2 },
    })

    expect(store.hasRestoreUndo('t1')).toBe(false)
    expect(store.restoreUndo('t1', undo2)).toBeUndefined()
    expect(store.restoreUndo('t1', undo1)).toBeUndefined()
  })

  it('migrates legacy databases with UNIQUE(thread_id) on restore_undos to allow stacked restores', () => {
    store.close()
    // Recreate restore_undos with the legacy UNIQUE constraint on thread_id.
    const raw = new DatabaseSync(dbPath)
    try {
      raw.exec(`
        DROP TABLE restore_undos;
        CREATE TABLE restore_undos (
          token            TEXT PRIMARY KEY,
          thread_id        TEXT NOT NULL UNIQUE,
          checkpoint_seq   INTEGER NOT NULL,
          snapshot_commit  TEXT NOT NULL,
          events_json      TEXT NOT NULL,
          checkpoints_json TEXT NOT NULL,
          files_json       TEXT,
          restored_before  INTEGER,
          restored_commit  TEXT
        );
      `)
    } finally {
      raw.close()
    }

    store = new Store(dbPath)
    const seq1 = store.append('t1', userMsg('u1', 'turn-1', 'first'))
    const seq2 = store.append('t1', userMsg('u2', 'turn-2', 'second'))
    store.append('t1', userMsg('u3', 'turn-3', 'third'))

    const undo1 = store.saveRestoreUndo('t1', seq2, 'a'.repeat(40))
    const undo2 = store.saveRestoreUndo('t1', seq1, 'b'.repeat(40))
    expect(store.applyRestoreUndo('t1', undo2)).toBe(undo1)
    expect(store.applyRestoreUndo('t1', undo1)).toBeUndefined()
  })

  it('includes command items in readWrites (S041)', async () => {
    const seq1 = store.append('t1', userMsg('u1', 'turn-1', 'run shell'))
    store.append('t1', {
      type: 'item.completed',
      item: {
        id: 'cmd-1',
        turnId: 'turn-1',
        type: 'command',
        status: 'completed',
        command: 'printf two > cl2.txt && mv a.txt cl-moved.txt',
        createdAt: 2,
      },
    })
    const writes: WriteEvent[] = []
    await store.readWrites('t1', seq1, (event) => writes.push(event))
    expect(writes).toHaveLength(1)
    expect(writes[0]!.type === 'item.completed' && writes[0]!.item.type).toBe('command')
  })
})
