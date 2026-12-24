import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCodexHistorySource } from './history.js'
import { turnDiff } from './turn-diff.js'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const edit = (file: string, ...hunk: string[]) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${hunk.join('\n')}\n`

const createEmpty = (file: string) => `diff --git a/${file} b/${file}\nnew file mode 100644\n`

const createFile = (file: string, ...hunk: string[]) =>
  `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n${hunk.join('\n')}\n`

const deleteFile = (file: string, ...hunk: string[]) =>
  `diff --git a/${file} b/${file}\ndeleted file mode 100644\n--- a/${file}\n+++ /dev/null\n${hunk.join('\n')}\n`

const deleteEmpty = (file: string) => `diff --git a/${file} b/${file}\ndeleted file mode 100644\n`

const renameOnly = (from: string, to: string) =>
  `diff --git a/${from} b/${to}\nrename from ${from}\nrename to ${to}\n`

const renameEdit = (from: string, to: string, ...hunk: string[]) =>
  `diff --git a/${from} b/${to}\nrename from ${from}\nrename to ${to}\n--- a/${from}\n+++ b/${to}\n${hunk.join('\n')}\n`

function applyReverse(filesAfter: Record<string, string>, patch: string): Record<string, string> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-turn-diff-s046-'))
  dirs.push(dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  for (const [name, content] of Object.entries(filesAfter)) {
    writeFileSync(path.join(dir, name), content)
  }
  if (patch) {
    // Git for Windows would write its own line ends otherwise.
    const apply = ['-c', 'core.autocrlf=false', 'apply', '--reverse', '--recount']
    execFileSync('git', [...apply, '--whitespace=nowarn', '-'], {
      cwd: dir,
      input: patch,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  }
  return Object.fromEntries(
    readdirSync(dir)
      .filter((name) => name !== '.git')
      .sort()
      .map((name) => [name, readFileSync(path.join(dir, name), 'utf8')]),
  )
}

describe('S046: imported Codex turnDiff composition and git reverse', () => {
  it('composes a rename with edit followed by a disjoint edit on the moved path', () => {
    const patch = turnDiff([
      renameEdit('keep.txt', 'moved.txt', '@@ -1,3 +1,3 @@', ' 1', '-2', '+TWO', ' 3'),
      edit('moved.txt', '@@ -8,3 +8,3 @@', ' 8', '-9', '+NINE', ' 10'),
    ])

    expect(patch.match(/^diff --git /gm)).toHaveLength(1)
    expect(patch).toContain(
      'diff --git a/keep.txt b/moved.txt\nrename from keep.txt\nrename to moved.txt\n',
    )
    expect(applyReverse({ 'moved.txt': '1\nTWO\n3\n4\n5\n6\n7\n8\nNINE\n10\n' }, patch)).toEqual({
      'keep.txt': '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n',
    })
  })

  it('composes a rename with edit followed by an overlapping edit on the same line', () => {
    const patch = turnDiff([
      renameEdit('keep.txt', 'moved.txt', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three'),
      edit('moved.txt', '@@ -1,3 +1,3 @@', ' one', '-TWO', '+2', ' three'),
    ])

    expect(applyReverse({ 'moved.txt': 'one\n2\nthree\n' }, patch)).toEqual({
      'keep.txt': 'one\ntwo\nthree\n',
    })
  })

  it('composes an edit followed by a rename', () => {
    const patch = turnDiff([
      edit('keep.txt', '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three'),
      renameOnly('keep.txt', 'moved.txt'),
    ])

    expect(applyReverse({ 'moved.txt': 'one\nTWO\nthree\n' }, patch)).toEqual({
      'keep.txt': 'one\ntwo\nthree\n',
    })
  })

  it('composes a file created and then renamed into a single creation at the final name', () => {
    const patch = turnDiff([
      createFile('first.txt', '@@ -0,0 +1,2 @@', '+hello', '+world'),
      renameEdit('first.txt', 'final.txt', '@@ -1,2 +1,2 @@', ' hello', '-world', '+WORLD'),
    ])

    expect(patch).toBe(createFile('final.txt', '@@ -0,0 +1,2 @@', '+hello', '+WORLD'))
    expect(applyReverse({ 'final.txt': 'hello\nWORLD\n' }, patch)).toEqual({})
  })

  it('composes a file created empty and then filled into a single creation', () => {
    const patch = turnDiff([
      createEmpty('empty.txt'),
      edit('empty.txt', '@@ -0,0 +1,2 @@', '+alpha', '+beta'),
    ])

    expect(patch).toBe(createFile('empty.txt', '@@ -0,0 +1,2 @@', '+alpha', '+beta'))
    expect(applyReverse({ 'empty.txt': 'alpha\nbeta\n' }, patch)).toEqual({})
  })

  it('composes a file created with a trailing newline and then stripped of its final newline', () => {
    const patch = turnDiff([
      createFile('note.txt', '@@ -0,0 +1,2 @@', '+one', '+two'),
      edit('note.txt', '@@ -1,2 +1,2 @@', ' one', '-two', '+two', '\\ No newline at end of file'),
    ])

    expect(patch).toBe(
      createFile('note.txt', '@@ -0,0 +1,2 @@', '+one', '+two', '\\ No newline at end of file'),
    )
    expect(applyReverse({ 'note.txt': 'one\ntwo' }, patch)).toEqual({})
  })

  it('composes edits to a file without a final newline and restores exact bytes on reverse', () => {
    const patch = turnDiff([
      edit('noeof.txt', '@@ -1,2 +1,2 @@', '-a', '+A', ' b', '\\ No newline at end of file'),
      edit('noeof.txt', '@@ -1,2 +1,3 @@', ' A', '-b', '\\ No newline at end of file', '+b', '+c'),
    ])

    expect(applyReverse({ 'noeof.txt': 'A\nb\nc\n' }, patch)).toEqual({
      'noeof.txt': 'a\nb',
    })
  })

  it('composes rename chains, rename-back, rename-then-delete, and create-rename-delete', () => {
    const chain = turnDiff([renameOnly('a.txt', 'b.txt'), renameOnly('b.txt', 'c.txt')])
    expect(applyReverse({ 'c.txt': 'same\n' }, chain)).toEqual({ 'a.txt': 'same\n' })

    const back = turnDiff([renameOnly('a.txt', 'b.txt'), renameOnly('b.txt', 'a.txt')])
    expect(back).toBe('')

    const renamedThenDeleted = turnDiff([
      renameEdit('a.txt', 'b.txt', '@@ -1,1 +1,1 @@', '-old', '+new'),
      deleteFile('b.txt', '@@ -1,1 +0,0 @@', '-new'),
    ])
    expect(applyReverse({}, renamedThenDeleted)).toEqual({ 'a.txt': 'old\n' })

    const createdRenamedDeleted = turnDiff([
      createEmpty('a.txt'),
      renameOnly('a.txt', 'b.txt'),
      deleteEmpty('b.txt'),
    ])
    expect(createdRenamedDeleted).toBe('')
  })

  it('handles delete-then-recreate, rename-then-recreate, and swaps cleanly on reverse', () => {
    const recreated = turnDiff([
      deleteFile('a.txt', '@@ -1,1 +0,0 @@', '-old'),
      createFile('a.txt', '@@ -0,0 +1,1 @@', '+new'),
    ])
    expect(applyReverse({ 'a.txt': 'new\n' }, recreated)).toEqual({ 'a.txt': 'old\n' })

    const movedAndRecreated = turnDiff([
      renameOnly('a.txt', 'b.txt'),
      createFile('a.txt', '@@ -0,0 +1,1 @@', '+brand new'),
    ])
    expect(
      applyReverse({ 'a.txt': 'brand new\n', 'b.txt': 'original\n' }, movedAndRecreated),
    ).toEqual({ 'a.txt': 'original\n' })

    const swapped = turnDiff([
      renameOnly('a.txt', 'tmp.txt'),
      renameOnly('b.txt', 'a.txt'),
      renameOnly('tmp.txt', 'b.txt'),
    ])
    expect(applyReverse({ 'a.txt': 'from b\n', 'b.txt': 'from a\n' }, swapped)).toEqual({
      'a.txt': 'from a\n',
      'b.txt': 'from b\n',
    })
  })

  it('handles spaces in renamed paths and empty-created files that are renamed', () => {
    const spaced = turnDiff([
      renameEdit('my keep.txt', 'my moved.txt', '@@ -1,2 +1,2 @@', ' one', '-two', '+TWO'),
      edit('my moved.txt', '@@ -1,2 +1,2 @@', ' one', '-TWO', '+2'),
    ])
    expect(applyReverse({ 'my moved.txt': 'one\n2\n' }, spaced)).toEqual({
      'my keep.txt': 'one\ntwo\n',
    })

    const emptyRenamed = turnDiff([
      createEmpty('first empty.txt'),
      renameOnly('first empty.txt', 'final empty.txt'),
    ])
    expect(emptyRenamed).toBe(createEmpty('final empty.txt'))
    expect(applyReverse({ 'final empty.txt': '' }, emptyRenamed)).toEqual({})
  })

  it('produces a cleanly reversible diff.updated from an imported Codex rollout', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'codex-home-s046-'))
    const repo = mkdtempSync(path.join(os.tmpdir(), 'codex-repo-s046-'))
    dirs.push(home, repo)
    const dir = path.join(home, 'sessions', '2026', '11', '01')
    await mkdir(dir, { recursive: true })
    const threadId = '019a0000-0000-7000-8000-000000000046'
    const at = '2026-11-01T10:00:00.000Z'
    const lines = [
      { type: 'session_meta', timestamp: at, payload: { id: threadId, cwd: repo, timestamp: at } },
      { type: 'event_msg', timestamp: at, payload: { type: 'task_started', turn_id: 'turn-1' } },
      { type: 'event_msg', timestamp: at, payload: { type: 'user_message', message: 'Refactor' } },
      {
        type: 'event_msg',
        timestamp: at,
        payload: {
          type: 'item_completed',
          turn_id: 'turn-1',
          item: {
            type: 'FileChange',
            id: 'fc-1',
            changes: [
              {
                path: path.join(repo, 'keep.txt'),
                kind: { type: 'update', move_path: path.join(repo, 'moved.txt') },
                diff: '@@ -1,3 +1,3 @@\n 1\n-2\n+TWO\n 3\n',
              },
              {
                path: path.join(repo, 'empty.txt'),
                kind: { type: 'add' },
                content: '',
              },
            ],
          },
        },
      },
      {
        type: 'event_msg',
        timestamp: at,
        payload: {
          type: 'item_completed',
          turn_id: 'turn-1',
          item: {
            type: 'FileChange',
            id: 'fc-2',
            changes: [
              {
                path: path.join(repo, 'moved.txt'),
                kind: { type: 'update' },
                diff: '@@ -8,3 +8,3 @@\n 8\n-9\n+NINE\n 10\n',
              },
              {
                path: path.join(repo, 'empty.txt'),
                kind: { type: 'update' },
                diff: '@@ -0,0 +1,1 @@\n+filled\n',
              },
            ],
          },
        },
      },
      { type: 'event_msg', timestamp: at, payload: { type: 'task_complete', turn_id: 'turn-1' } },
    ]
    await writeFile(
      path.join(dir, `rollout-2026-11-01T10-00-00-${threadId}.jsonl`),
      `${lines.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
    )

    const source = createCodexHistorySource({ codexHome: home })
    const [session] = await source.list()
    const events = await source.read(session!)
    const diffEvent = events.find((event) => event.type === 'diff.updated')
    expect(diffEvent?.type).toBe('diff.updated')
    const patch = diffEvent?.type === 'diff.updated' ? diffEvent.diff : ''

    expect(
      applyReverse(
        { 'moved.txt': '1\nTWO\n3\n4\n5\n6\n7\n8\nNINE\n10\n', 'empty.txt': 'filled\n' },
        patch,
      ),
    ).toEqual({
      'keep.txt': '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n',
    })
  })
})
