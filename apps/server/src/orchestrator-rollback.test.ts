import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESIGN_BRIEF_ATTACHMENT } from '@harness/design-agent'
import * as checkpoint from './checkpoint.js'
import { harness, message, turnStarted, text, fileEdit } from './orchestrator.test-support.js'

describe('rolling a session back', () => {
  let repo: string

  beforeEach(() => {
    repo = mkdtempSync(path.join(os.tmpdir(), 'harness-cp-orch-'))
    execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true })
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, windowsHide: true })
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    git('config', 'core.autocrlf', 'false')
    writeFileSync(path.join(repo, 'file.txt'), 'original\n')
    git('add', '.')
    git('commit', '-m', 'first')
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  it('takes a checkpoint before the agent writes, not after', async () => {
    const { orchestrator } = harness()

    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'change the file')

    // A checkpoint taken afterwards would record the damage rather than the
    // state worth returning to.
    const checkpoints = orchestrator.checkpoints(thread.id)
    expect(checkpoints).toHaveLength(1)
    expect(checkpoints[0]?.label).toBe('change the file')
  })

  it('stores a checkpoint label that stops before an emoji split at 60 code units', async () => {
    const { orchestrator } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'y'.repeat(59) + '🌊 reply with ok')
    expect(orchestrator.checkpoints(thread.id)[0]?.label).toBe(`${'y'.repeat(59)}…`)
  })

  it('stores an ascii checkpoint label cut at 60 code units', async () => {
    const { orchestrator } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'b'.repeat(80))
    expect(orchestrator.checkpoints(thread.id)[0]?.label).toBe(`${'b'.repeat(60)}…`)
  })

  it('stores an end-trimmed ellipsis for a long prompt and the prompt itself when it is short', async () => {
    const { orchestrator } = harness()
    const longThread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(longThread.id, `${'word '.repeat(12)}more`)
    const nested = path.join(repo, 'nested')
    mkdirSync(nested)
    const shortThread = await orchestrator.startThread('codex', nested)
    await orchestrator.sendTurn(shortThread.id, 'keep this short')
    expect(orchestrator.checkpoints(longThread.id)[0]?.label).toBe(
      'word word word word word word word word word word word word…',
    )
    expect(orchestrator.checkpoints(shortThread.id)[0]?.label).toBe('keep this short')
  })

  it('refuses restore through another task while the shared checkout is busy', async () => {
    const { orchestrator, sessions } = harness()
    const first = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(first.id, 'save original')
    writeFileSync(path.join(repo, 'first.txt'), 'first task work\n')
    sessions[0]!.emit(fileEdit(path.join(repo, 'first.txt'), 's1-turn'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const point = orchestrator.checkpoints(first.id)[0]!
    const nested = path.join(repo, 'nested')
    mkdirSync(nested)
    const second = await orchestrator.startThread('codex', nested)
    sessions[1]!.turnIds.push('busy-turn')
    await orchestrator.sendTurn(second.id, 'working')
    await expect(orchestrator.restoreCheckpoint(first.id, point.id)).rejects.toThrow(
      /Chats are still working in this folder/,
    )
    sessions[1]!.emit(turnStarted(second.id, 'busy-turn'))
    writeFileSync(path.join(repo, 'file.txt'), 'second task work\n')
    await expect(orchestrator.restoreCheckpoint(first.id, point.id)).rejects.toThrow(
      /Chats are still working in this folder/,
    )
    await expect(orchestrator.undoRestore(first.id, 'old-token')).rejects.toThrow(
      /Chats are still working in this folder/,
    )
    await expect(orchestrator.undoTurnChanges(first.id, 'turn', 'patch')).rejects.toThrow(
      /Chats are still working in this folder/,
    )
    await expect(orchestrator.switchBranch(repo, 'main')).rejects.toThrow(
      /Chats are still working in this folder/,
    )
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('second task work\n')
    expect(existsSync(path.join(repo, 'first.txt'))).toBe(true)
    sessions[1]!.emit({ type: 'turn.completed', turnId: 'busy-turn', status: 'completed' })
    await orchestrator.restoreCheckpoint(first.id, point.id)
    expect(existsSync(path.join(repo, 'first.txt'))).toBe(false)
    // The other task's work is its own.
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('second task work\n')
    await orchestrator.disposeAll()
  })

  it('releases the shared checkout when a start with the old Design marker throws before the agent accepts it', async () => {
    const { orchestrator, sessions } = harness()
    try {
      const first = await orchestrator.startThread('codex', repo)
      await orchestrator.sendTurn(first.id, 'save original')
      writeFileSync(path.join(repo, 'file.txt'), 'changed\n')
      sessions[0]!.emit(fileEdit(path.join(repo, 'file.txt'), 's1-turn'))
      sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
      const point = orchestrator.checkpoints(first.id)[0]!
      const designer = await orchestrator.startThread('codex', repo)
      sessions[1]!.sendTurn = () => {
        throw new Error('provider failed before returning a promise')
      }

      await expect(
        orchestrator.sendTurn(designer.id, 'Build a site.', [DESIGN_BRIEF_ATTACHMENT]),
      ).rejects.toThrow('provider failed before returning a promise')

      // A start that never reached the agent must not keep the chat "starting"
      // or hold the checkout that restores in other chats need.
      expect(orchestrator.isTurnRunning(designer.id)).toBe(false)
      await orchestrator.restoreCheckpoint(first.id, point.id)
      expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    } finally {
      await orchestrator.disposeAll()
    }
  })

  it('builds the turn diff from its checkpoint when the agent reports none, and undoes it', async () => {
    const { orchestrator, sessions, store } = harness()
    const thread = await orchestrator.startThread('claude-code', repo)
    sessions[0]!.turnIds.push('turn-1')
    await orchestrator.sendTurn(thread.id, 'change the file and add one')
    sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))
    writeFileSync(path.join(repo, 'file.txt'), 'agent change\n')
    writeFileSync(path.join(repo, 'added.txt'), 'new file\n')
    sessions[0]!.emit(fileEdit('file.txt', 'turn-1'))
    // Claude Code names files by absolute path.
    sessions[0]!.emit(fileEdit(path.join(repo, 'added.txt'), 'turn-1'))
    sessions[0]!.emit(message('Done.', 'turn-1'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })

    await vi.waitFor(() => expect(store.turnDiff(thread.id, 'turn-1')).toBeTruthy(), {
      timeout: 15_000,
    })
    const diff = store.turnDiff(thread.id, 'turn-1')!
    expect(diff).toContain('diff --git a/file.txt b/file.txt')
    expect(diff).toContain('+agent change')
    expect(diff).toContain('diff --git a/added.txt b/added.txt')

    await orchestrator.undoTurnChanges(thread.id, 'turn-1', diff)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    expect(existsSync(path.join(repo, 'added.txt'))).toBe(false)
    await orchestrator.disposeAll()
  })

  it('keeps files the agent did not report out of a turn diff built from its checkpoint', async () => {
    const { orchestrator, sessions, store } = harness()
    const thread = await orchestrator.startThread('claude-code', repo)
    sessions[0]!.turnIds.push('turn-1')
    await orchestrator.sendTurn(thread.id, 'change the file')
    sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))
    writeFileSync(path.join(repo, 'file.txt'), 'agent change\n')
    sessions[0]!.emit(fileEdit('file.txt', 'turn-1'))
    // Meanwhile the user edits another file, and a command rewrites a third.
    writeFileSync(path.join(repo, 'notes.txt'), 'user work\n')
    writeFileSync(path.join(repo, 'formatted.txt'), 'from a formatter\n')
    sessions[0]!.emit({
      type: 'item.completed',
      item: {
        id: 'cmd-1',
        turnId: 'turn-1',
        type: 'command',
        status: 'completed',
        command: 'npx prettier --write .',
        createdAt: 0,
      },
    })
    sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })

    await vi.waitFor(() => expect(store.turnDiff(thread.id, 'turn-1')).toBeTruthy(), {
      timeout: 15_000,
    })
    const diff = store.turnDiff(thread.id, 'turn-1')!
    expect(diff).toContain('diff --git a/file.txt b/file.txt')
    expect(diff).not.toContain('notes.txt')
    expect(diff).not.toContain('formatted.txt')

    await orchestrator.undoTurnChanges(thread.id, 'turn-1', diff)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    expect(readFileSync(path.join(repo, 'notes.txt'), 'utf8')).toBe('user work\n')
    await orchestrator.disposeAll()
  })

  it("keeps an agent's own turn diff", async () => {
    const { orchestrator, sessions, store } = harness()
    const thread = await orchestrator.startThread('claude-code', repo)
    sessions[0]!.turnIds.push('turn-1')
    await orchestrator.sendTurn(thread.id, 'change the file')
    sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))
    writeFileSync(path.join(repo, 'file.txt'), 'agent change\n')
    sessions[0]!.emit(fileEdit('file.txt', 'turn-1'))
    sessions[0]!.emit({ type: 'diff.updated', turnId: 'turn-1', diff: 'agent patch' })
    sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })

    await orchestrator.disposeAll()
    expect(store.turnDiff(thread.id, 'turn-1')).toBe('agent patch')
  })

  it('takes no second snapshot after a turn that ran no command and changed no file', async () => {
    const { orchestrator, sessions, store } = harness()
    const thread = await orchestrator.startThread('claude-code', repo)
    sessions[0]!.turnIds.push('turn-1')
    await orchestrator.sendTurn(thread.id, 'only answer')
    sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))
    writeFileSync(path.join(repo, 'unrelated.txt'), 'user work\n')
    sessions[0]!.emit(message('An answer.', 'turn-1'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })

    await orchestrator.disposeAll()
    expect(store.turnDiff(thread.id, 'turn-1')).toBeUndefined()
  })

  it('takes no second snapshot for an agent that reports its turn diffs itself', async () => {
    const { orchestrator, sessions, store } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    sessions[0]!.turnIds.push('turn-1')
    await orchestrator.sendTurn(thread.id, 'only answer')
    sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))
    writeFileSync(path.join(repo, 'unrelated.txt'), 'user work\n')
    sessions[0]!.emit(fileEdit('unrelated.txt', 'turn-1'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })

    await orchestrator.disposeAll()
    expect(store.turnDiff(thread.id, 'turn-1')).toBeUndefined()
  })

  it('builds no turn diff when another chat worked in the same checkout', async () => {
    const { orchestrator, sessions, store } = harness()
    const first = await orchestrator.startThread('claude-code', repo)
    const second = await orchestrator.startThread('claude-code', repo)
    sessions[0]!.turnIds.push('turn-1')
    sessions[1]!.turnIds.push('turn-2')
    await orchestrator.sendTurn(first.id, 'change the file')
    sessions[0]!.emit(turnStarted(first.id, 'turn-1'))
    await orchestrator.sendTurn(second.id, 'add a file')
    sessions[1]!.emit(turnStarted(second.id, 'turn-2'))
    writeFileSync(path.join(repo, 'file.txt'), 'first chat\n')
    writeFileSync(path.join(repo, 'added.txt'), 'second chat\n')
    sessions[0]!.emit(fileEdit('file.txt', 'turn-1'))
    sessions[1]!.emit(fileEdit('added.txt', 'turn-2'))
    sessions[1]!.emit({ type: 'turn.completed', turnId: 'turn-2', status: 'completed' })
    sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })

    await orchestrator.disposeAll()
    expect(store.turnDiff(first.id, 'turn-1')).toBeUndefined()
    expect(store.turnDiff(second.id, 'turn-2')).toBeUndefined()
  })

  it('undoes only the patch from an edit block and keeps the conversation', async () => {
    const { orchestrator, sessions, store } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    sessions[0]!.turnIds.push('turn-1')
    await orchestrator.sendTurn(thread.id, 'change one file')
    sessions[0]!.emit(turnStarted(thread.id, 'turn-1'))

    writeFileSync(path.join(repo, 'file.txt'), 'agent change\n')
    const relative = execFileSync('git', ['diff', '--binary', '--no-color', '--', 'file.txt'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
    })
    const root = repo.replaceAll('\\', '/')
    // In one pass: a second replace would also rewrite the `b/file.txt` at the end of a
    // temporary folder whose random name ends in "b" (one run in 62).
    const absolute = relative.replaceAll(
      /([ab])\/file\.txt/g,
      (_match, side: string) => `${side}/${root}/file.txt`,
    )
    sessions[0]!.emit({ type: 'diff.updated', turnId: 'turn-1', diff: absolute })
    sessions[0]!.emit(message('Done with the requested edit.', 'turn-1'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 'turn-1', status: 'completed' })
    writeFileSync(path.join(repo, 'unrelated.txt'), 'user work\n')

    await orchestrator.undoTurnChanges(thread.id, 'turn-1', absolute)

    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    expect(readFileSync(path.join(repo, 'unrelated.txt'), 'utf8')).toBe('user work\n')
    expect(text(store.history(thread.id))).toEqual(['Done with the requested edit.'])
    expect(store.turnDiff(thread.id, 'turn-1')).toBe('')
  })

  it('puts the files back and drops the conversation that described them', async () => {
    const { sessions, store, orchestrator } = harness()

    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'first task')
    sessions[0]!.emit(message('did the first thing'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })

    await orchestrator.sendTurn(thread.id, 'second task')
    writeFileSync(path.join(repo, 'file.txt'), 'the agent went the wrong way\n')
    sessions[0]!.emit(fileEdit(path.join(repo, 'file.txt'), 's1-turn'))
    sessions[0]!.emit(message('did the wrong thing'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })

    const second = orchestrator.checkpoints(thread.id)[1]!
    await orchestrator.restoreCheckpoint(thread.id, second.id)

    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    // Leaving the transcript would have it describing work that is gone.
    const texts = store
      .history(thread.id)
      .map((e) => (e.event.type === 'item.completed' ? e.event.item.text : undefined))
      .filter(Boolean)
    expect(texts).toEqual(['did the first thing'])
  })

  it('restores files and conversation when a restore is undone', async () => {
    const { orchestrator, sessions, store } = harness()

    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'a task')
    writeFileSync(path.join(repo, 'file.txt'), 'work the user might want\n')
    sessions[0]!.emit(fileEdit('file.txt', 's1-turn'))
    sessions[0]!.emit(message('work the user might want'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })

    const first = orchestrator.checkpoints(thread.id)[0]!
    const { undo } = await orchestrator.restoreCheckpoint(thread.id, first.id)

    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    expect(store.history(thread.id)).toEqual([])

    await orchestrator.undoRestore(thread.id, undo)

    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('work the user might want\n')
    // The file change has no text.
    expect(text(store.history(thread.id))).toEqual([undefined, 'work the user might want'])
    await expect(orchestrator.undoRestore(thread.id, undo)).rejects.toThrow(
      'restore can no longer be undone',
    )
  })

  it('names what changed since a checkpoint', async () => {
    const { orchestrator, sessions } = harness()

    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'a task')
    writeFileSync(path.join(repo, 'file.txt'), 'changed\n')
    writeFileSync(path.join(repo, 'new.txt'), 'added\n')
    sessions[0]!.emit(fileEdit('file.txt', 's1-turn'))
    sessions[0]!.emit(fileEdit(path.join(repo, 'new.txt'), 's1-turn'))

    const first = orchestrator.checkpoints(thread.id)[0]!
    const files = await orchestrator.changedSinceCheckpoint(thread.id, first.id)
    expect(files.sort()).toEqual(['file.txt', 'new.txt'])
  })

  it('puts back only the files the chat changed itself, and its Undo only those', async () => {
    const { orchestrator, sessions } = harness()
    const read = (file: string) => readFileSync(path.join(repo, file), 'utf8')
    writeFileSync(path.join(repo, 'other.txt'), 'other original\n')
    execFileSync('git', ['add', '.'], { cwd: repo, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'other'], { cwd: repo, windowsHide: true })

    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'change the file')
    writeFileSync(path.join(repo, 'file.txt'), 'the chat changed this\n')
    writeFileSync(path.join(repo, 'made.txt'), 'the chat made this\n')
    sessions[0]!.emit(fileEdit(path.join(repo, 'file.txt'), 's1-turn'))
    sessions[0]!.emit(fileEdit('made.txt', 's1-turn'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    // Another chat in the same folder, and the user (or an editor, or a generator).
    const other = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(other.id, 'change the other file')
    writeFileSync(path.join(repo, 'other.txt'), 'another chat changed this\n')
    sessions[1]!.emit(fileEdit(path.join(repo, 'other.txt'), 's2-turn'))
    sessions[1]!.emit({ type: 'turn.completed', turnId: 's2-turn', status: 'completed' })
    writeFileSync(path.join(repo, 'user.txt'), 'the user made this\n')

    const point = orchestrator.checkpoints(thread.id)[0]!
    const listed = await orchestrator.changedSinceCheckpoint(thread.id, point.id)
    expect(listed.sort()).toEqual(['file.txt', 'made.txt'])
    const { undo } = await orchestrator.restoreCheckpoint(thread.id, point.id)

    expect(read('file.txt')).toBe('original\n')
    expect(existsSync(path.join(repo, 'made.txt'))).toBe(false)
    expect(read('other.txt')).toBe('another chat changed this\n')
    expect(read('user.txt')).toBe('the user made this\n')

    // Someone goes on meanwhile: Undo puts back the chat's files and leaves theirs.
    writeFileSync(path.join(repo, 'other.txt'), 'changed again\n')
    await orchestrator.undoRestore(thread.id, undo)
    expect(read('file.txt')).toBe('the chat changed this\n')
    expect(read('made.txt')).toBe('the chat made this\n')
    expect(read('other.txt')).toBe('changed again\n')
    expect(read('user.txt')).toBe('the user made this\n')
    await orchestrator.disposeAll()
  })

  it("counts the files the sub-agents it started wrote as the chat's own", async () => {
    const { orchestrator, sessions, store } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'delegate the change')
    store.addThread({
      id: 'sub-agent',
      projectPath: repo,
      provider: 'codex',
      title: 'Sub-agent',
      createdAt: Date.now(),
      ephemeral: true,
      ownerThreadId: thread.id,
    })
    writeFileSync(path.join(repo, 'file.txt'), 'sub-agent work\n')
    store.append('sub-agent', fileEdit(path.join(repo, 'file.txt'), 'sub-turn'))
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })

    const point = orchestrator.checkpoints(thread.id)[0]!
    expect(await orchestrator.changedSinceCheckpoint(thread.id, point.id)).toEqual(['file.txt'])
    await orchestrator.restoreCheckpoint(thread.id, point.id)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    await orchestrator.disposeAll()
  })

  it('rejects inspection of a missing checkpoint', async () => {
    const { orchestrator } = harness()
    const thread = await orchestrator.startThread('codex', repo)

    await expect(orchestrator.changedSinceCheckpoint(thread.id, 404)).rejects.toThrow(
      'no such checkpoint',
    )
  })

  it('refuses to restore while the agent is still writing', async () => {
    const { orchestrator, sessions } = harness()

    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'a task')
    sessions[0]!.emit({
      type: 'turn.started',
      turn: { id: 'turn-1', threadId: thread.id, status: 'running', createdAt: 0 },
    })

    const checkpoint = orchestrator.checkpoints(thread.id)[0]!
    await expect(orchestrator.restoreCheckpoint(thread.id, checkpoint.id)).rejects.toThrow(
      'cannot restore during a running turn',
    )
  })

  it('refuses to restore while a turn is still taking its checkpoint', async () => {
    const { orchestrator } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'first task')
    const first = orchestrator.checkpoints(thread.id)[0]!

    let release = (_value: checkpoint.Snapshot) => {}
    vi.spyOn(checkpoint, 'takeSnapshot').mockReturnValueOnce(
      new Promise<checkpoint.Snapshot>((resolve) => (release = resolve)),
    )
    const sending = orchestrator.sendTurn(thread.id, 'second task')
    await vi.waitFor(() => expect(orchestrator.isTurnRunning(thread.id)).toBe(true))

    try {
      await expect(orchestrator.restoreCheckpoint(thread.id, first.id)).rejects.toThrow(
        'cannot restore during a running turn',
      )
    } finally {
      release({ commit: 'checkpoint', clean: true })
      await sending
    }
  })

  it('refuses to undo a restore while a turn is still taking its checkpoint', async () => {
    const { orchestrator, sessions } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'first task')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    writeFileSync(path.join(repo, 'file.txt'), 'work to restore later\n')
    const first = orchestrator.checkpoints(thread.id)[0]!
    const { undo } = await orchestrator.restoreCheckpoint(thread.id, first.id)

    let release = (_value: checkpoint.Snapshot) => {}
    vi.spyOn(checkpoint, 'takeSnapshot').mockReturnValueOnce(
      new Promise<checkpoint.Snapshot>((resolve) => (release = resolve)),
    )
    const sending = orchestrator.sendTurn(thread.id, 'second task')
    await vi.waitFor(() => expect(orchestrator.isTurnRunning(thread.id)).toBe(true))

    try {
      await expect(orchestrator.undoRestore(thread.id, undo)).rejects.toThrow(
        'cannot restore during a running turn',
      )
    } finally {
      release({ commit: 'checkpoint', clean: true })
      await sending
    }
  })

  it('refuses a second restore while the first restore is still in progress', async () => {
    const { orchestrator, sessions } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'first task')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const first = orchestrator.checkpoints(thread.id)[0]!

    let release = (_value: checkpoint.Snapshot) => {}
    const restoringSnapshot = new Promise<checkpoint.Snapshot>((resolve) => (release = resolve))
    const restoreSnapshot = vi
      .spyOn(checkpoint, 'restoreSnapshot')
      .mockClear()
      .mockReturnValueOnce(restoringSnapshot)
    const restoring = orchestrator.restoreCheckpoint(thread.id, first.id)
    await vi.waitFor(() => expect(restoreSnapshot).toHaveBeenCalledTimes(1))

    const history = Promise.resolve(orchestrator.history(thread.id))
    let historySettled = false
    void history.then(() => (historySettled = true))
    try {
      await new Promise((resolve) => setImmediate(resolve))
      expect(historySettled).toBe(false)
      await expect(orchestrator.restoreCheckpoint(thread.id, first.id)).rejects.toThrow(
        'cannot restore while another restore is running',
      )
    } finally {
      release({ commit: first.commit, clean: false })
      await restoring
    }
    expect(await history).toEqual([])
  })

  it('refuses a new turn while a checkpoint restore is still in progress', async () => {
    const { orchestrator, sessions } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'first task')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const first = orchestrator.checkpoints(thread.id)[0]!

    let release = (_value: checkpoint.Snapshot) => {}
    const restoringSnapshot = new Promise<checkpoint.Snapshot>((resolve) => (release = resolve))
    const restoreSnapshot = vi
      .spyOn(checkpoint, 'restoreSnapshot')
      .mockClear()
      .mockReturnValueOnce(restoringSnapshot)
    const restoring = orchestrator.restoreCheckpoint(thread.id, first.id)
    await vi.waitFor(() => expect(restoreSnapshot).toHaveBeenCalledTimes(1))

    try {
      await expect(orchestrator.sendTurn(thread.id, 'too soon')).rejects.toThrow(
        'cannot start a turn while restoring a checkpoint',
      )
      expect(sessions[0]!.sent).toEqual(['first task'])
    } finally {
      release({ commit: first.commit, clean: false })
      await restoring
    }
  })

  // Real Git worktrees, a checkpoint and a held rejection: ~5.7 s on a loaded Windows laptop.
  it('refuses restore and undo while a diff rejection is still in progress', async () => {
    const trees = path.join(path.dirname(repo), 'trees')
    const { orchestrator, store, sessions } = harness(trees)
    const thread = await orchestrator.startThread('codex', repo, { isolate: true })
    const worktree = store.thread(thread.id)!.worktreePath!
    await orchestrator.sendTurn(thread.id, 'first task')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    writeFileSync(path.join(worktree, 'file.txt'), 'work to restore later\n')
    const first = orchestrator.checkpoints(thread.id)[0]!
    const { undo } = await orchestrator.restoreCheckpoint(thread.id, first.id)

    // A new file: its rejection takes the full way, whose snapshot is held below (a change to a
    // tracked file is undone from the last read, with no snapshot to hold).
    writeFileSync(path.join(worktree, 'added.txt'), 'reject this change\n')
    const diff = await orchestrator.diff(thread.id)
    const file = diff.files.find((one) => one.path === 'added.txt')!
    const heldSnapshot = await checkpoint.takeSnapshot(worktree)
    let release = (_value: checkpoint.Snapshot) => {}
    const takeSnapshot = vi
      .spyOn(checkpoint, 'takeSnapshot')
      .mockClear()
      .mockReturnValueOnce(new Promise<checkpoint.Snapshot>((resolve) => (release = resolve)))
    const reviewing = orchestrator.reviewHunk(
      thread.id,
      diff.version,
      file.path,
      file.hunks[0]!.id,
      'reject',
    )
    await vi.waitFor(() => expect(takeSnapshot).toHaveBeenCalledTimes(1))

    try {
      await expect(orchestrator.restoreCheckpoint(thread.id, first.id)).rejects.toThrow(
        'cannot restore while a diff rejection is running',
      )
      await expect(orchestrator.undoRestore(thread.id, undo)).rejects.toThrow(
        'cannot restore while a diff rejection is running',
      )
    } finally {
      release(heldSnapshot)
      await reviewing.catch(() => undefined)
    }
  }, 60_000)

  it('keeps the original files as a recovery checkpoint when restore and rollback both fail', async () => {
    const { orchestrator, sessions } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'first task')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const first = orchestrator.checkpoints(thread.id)[0]!
    vi.spyOn(checkpoint, 'restoreSnapshot').mockRejectedValueOnce(
      new checkpoint.RestoreSnapshotError({ commit: 'original-files', clean: false }, [
        new Error('restore failed'),
        new Error('rollback failed'),
      ]),
    )

    await expect(orchestrator.restoreCheckpoint(thread.id, first.id)).rejects.toThrow(
      /Recovery: original files before failed restore/,
    )
    expect(orchestrator.checkpoints(thread.id).at(-1)).toMatchObject({
      commit: 'original-files',
      label: 'Recovery: original files before failed restore',
    })
  })

  it('refuses hunk and file rejection while a checkpoint restore is still in progress', async () => {
    const { orchestrator, sessions } = harness()
    const thread = await orchestrator.startThread('codex', repo)
    await orchestrator.sendTurn(thread.id, 'first task')
    sessions[0]!.emit({ type: 'turn.completed', turnId: 's1-turn', status: 'completed' })
    const first = orchestrator.checkpoints(thread.id)[0]!

    let release = (_value: checkpoint.Snapshot) => {}
    const restoreSnapshot = vi
      .spyOn(checkpoint, 'restoreSnapshot')
      .mockClear()
      .mockReturnValueOnce(new Promise<checkpoint.Snapshot>((resolve) => (release = resolve)))
    const restoring = orchestrator.restoreCheckpoint(thread.id, first.id)
    await vi.waitFor(() => expect(restoreSnapshot).toHaveBeenCalledTimes(1))

    try {
      await expect(
        orchestrator.reviewHunk(thread.id, 'version', 'file.txt', 'hunk', 'reject'),
      ).rejects.toThrow('Refresh the diff and try again.')
      await expect(
        orchestrator.reviewFile(thread.id, 'version', 'file.txt', 'reject'),
      ).rejects.toThrow('Refresh the diff and try again.')
    } finally {
      release({ commit: first.commit, clean: false })
      await restoring
    }
  })

  it('does not fail a turn just because the folder is not a repository', async () => {
    const { orchestrator } = harness()
    const plain = mkdtempSync(path.join(os.tmpdir(), 'harness-plain-'))

    const thread = await orchestrator.startThread('codex', plain)
    // A backup the user never asked for must not be able to block their work.
    await expect(orchestrator.sendTurn(thread.id, 'a task')).resolves.toBeDefined()
    expect(orchestrator.checkpoints(thread.id)).toEqual([])

    rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
})
