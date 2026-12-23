import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pathsOfToolCall, touchesOnlyWorkspace } from './workspace-paths.js'

let root: string
let workspace: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'acp-workspace-'))
  workspace = join(root, 'project')
  mkdirSync(join(workspace, 'src'), { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('pathsOfToolCall', () => {
  it('reads locations, diffs and the input paths grok sends', () => {
    expect(
      pathsOfToolCall({
        locations: [{ path: 'a.txt' }, {}],
        content: [
          { type: 'diff', path: 'b.txt', newText: 'x' },
          { type: 'content', content: { type: 'text', text: 'c.txt' } },
        ],
        rawInput: { file_path: 'c.txt', path: 'd.txt', target_file: 'e.txt', content: 'f.txt' },
      }),
    ).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'])
  })

  it('names nothing for a call without files', () => {
    expect(pathsOfToolCall({ title: 'Edit', rawInput: ['a.txt'], locations: null })).toEqual([])
  })
})

describe('touchesOnlyWorkspace', () => {
  it('needs at least one file and every file inside', () => {
    expect(touchesOnlyWorkspace({ rawInput: { file_path: 'a.txt' } }, workspace)).toBe(true)
    expect(touchesOnlyWorkspace({ title: 'a.txt' }, workspace)).toBe(false)
    expect(
      touchesOnlyWorkspace(
        { locations: [{ path: 'a.txt' }, { path: join(root, 'b.txt') }] },
        workspace,
      ),
    ).toBe(false)
  })
})
