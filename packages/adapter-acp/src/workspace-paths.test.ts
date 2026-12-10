import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { insideWorkspace, pathsOfToolCall, touchesOnlyWorkspace } from './workspace-paths.js'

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

describe('insideWorkspace', () => {
  it('accepts files in the project, new or existing, absolute or relative', () => {
    expect(insideWorkspace(join(workspace, 'notes.txt'), workspace)).toBe(true)
    expect(insideWorkspace(join(workspace, 'new', 'deep', 'file.ts'), workspace)).toBe(true)
    expect(insideWorkspace('src/app.ts', workspace)).toBe(true)
    expect(insideWorkspace('..notes', workspace)).toBe(true)
  })

  it('refuses the project folder itself, its parent and other folders', () => {
    expect(insideWorkspace(workspace, workspace)).toBe(false)
    expect(insideWorkspace(join(workspace, '..', 'other.txt'), workspace)).toBe(false)
    expect(insideWorkspace('../project-two/a.txt', workspace)).toBe(false)
    expect(insideWorkspace(join(root, 'project-two', 'a.txt'), workspace)).toBe(false)
    expect(insideWorkspace(join(workspace, 'a.txt'), '')).toBe(false)
  })

  it('follows a link in the project that points outside it', () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    // A junction needs no rights on Windows; elsewhere it is a directory link.
    symlinkSync(outside, join(workspace, 'linked'), 'junction')
    expect(insideWorkspace(join(workspace, 'linked', 'secret.txt'), workspace)).toBe(false)
  })

  it('accepts a project reached through a link', () => {
    const link = join(root, 'project-link')
    symlinkSync(workspace, link, 'junction')
    expect(insideWorkspace(join(workspace, 'a.txt'), link)).toBe(true)
    expect(insideWorkspace(join(link, 'a.txt'), workspace)).toBe(true)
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
