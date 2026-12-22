import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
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
    // As it comes off the wire: some agents send null where the protocol wants a list.
    const call = JSON.parse('{"title":"Edit","rawInput":["a.txt"],"locations":null}')
    expect(pathsOfToolCall(call)).toEqual([])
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

  // A written core.fsmonitor, core.hooksPath or hook runs a command at the next git call.
  it('refuses anything inside a git directory, at any level and in any spelling', () => {
    mkdirSync(join(workspace, '.git', 'hooks'), { recursive: true })
    for (const file of [
      join(workspace, '.git', 'config'),
      join(workspace, '.git', 'hooks', 'pre-commit'),
      '.git/config',
      '.git\\hooks\\pre-commit',
      join('vendor', 'lib', '.git', 'config'),
      join('.GIT', 'config'),
      join('.git.', 'config'),
      join('.git ', 'config'),
      join('.git::$INDEX_ALLOCATION', 'config'),
      '.git',
    ])
      expect(insideWorkspace(file, workspace), file).toBe(false)
    // Names that only look alike stay project files.
    expect(insideWorkspace('.gitignore', workspace)).toBe(true)
    expect(insideWorkspace(join('src', 'my.git.ts'), workspace)).toBe(true)
  })

  it('refuses a git directory reached through a link, a device path and a hard link', () => {
    mkdirSync(join(workspace, '.git', 'hooks'), { recursive: true })
    symlinkSync(join(workspace, '.git'), join(workspace, 'meta'), 'junction')
    expect(insideWorkspace(join('meta', 'hooks', 'pre-commit'), workspace)).toBe(false)
    expect(insideWorkspace(`\\\\?\\${join(workspace, 'a.txt')}`, workspace)).toBe(false)
    expect(insideWorkspace(`//server/share/a.txt`, workspace)).toBe(false)
    const outside = join(root, 'outside.txt')
    writeFileSync(outside, 'x')
    linkSync(outside, join(workspace, 'linked.txt'))
    expect(insideWorkspace('linked.txt', workspace)).toBe(false)
    writeFileSync(join(workspace, 'own.txt'), 'x')
    expect(insideWorkspace('own.txt', workspace)).toBe(true)
  })

  it('follows a link in the project that points outside it', () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    // A junction needs no rights on Windows; elsewhere it is a directory link.
    symlinkSync(outside, join(workspace, 'linked'), 'junction')
    expect(insideWorkspace(join(workspace, 'linked', 'secret.txt'), workspace)).toBe(false)
  })

  // A write through a link whose target is missing creates that target, wherever it lies.
  it('refuses a path through a link whose target does not exist', () => {
    mkdirSync(join(workspace, '.git'), { recursive: true })
    symlinkSync(join(root, 'outside', 'gone'), join(workspace, 'away'), 'junction')
    symlinkSync(join(workspace, '.git', 'hooks'), join(workspace, 'meta'), 'junction')
    symlinkSync(join(workspace, 'src', 'later'), join(workspace, 'soon'), 'junction')
    expect(insideWorkspace(join('away', 'new.txt'), workspace)).toBe(false)
    expect(insideWorkspace(join('meta', 'pre-commit'), workspace)).toBe(false)
    expect(insideWorkspace(join(workspace, 'meta', 'pre-commit'), workspace)).toBe(false)
    expect(insideWorkspace(join('soon', 'a.txt'), workspace)).toBe(false)
    // File links need Developer Mode or admin rights on Windows; skip them where they are refused.
    const fileLinks: [string, string][] = [
      ['escape', join(root, 'outside', 'new.txt')],
      ['hook', join(workspace, '.git', 'hooks', 'pre-commit')],
    ]
    for (const [name, target] of fileLinks) {
      try {
        symlinkSync(target, join(workspace, name), 'file')
      } catch {
        continue
      }
      expect(insideWorkspace(name, workspace), name).toBe(false)
    }
  })

  // macOS and Linux resolve `docs` before `..`, so `docs/../config` with docs -> .git/hooks
  // writes .git/config, while the lexical path is the project's own `config`.
  it('refuses any path with a `..` segment, also one that ends inside the project', () => {
    const outside = join(root, 'outside', 'sub')
    mkdirSync(join(workspace, '.git', 'hooks'), { recursive: true })
    mkdirSync(outside, { recursive: true })
    // A junction needs no rights on Windows; elsewhere it is a directory link.
    symlinkSync(join(workspace, '.git', 'hooks'), join(workspace, 'docs'), 'junction')
    symlinkSync(outside, join(workspace, 'shared'), 'junction')
    for (const file of [
      'docs/../config',
      'docs\\..\\config',
      `${workspace}${sep}docs${sep}..${sep}config`,
      'shared/../x.txt',
      'src/../a.txt',
      '..',
    ])
      expect(insideWorkspace(file, workspace), file).toBe(false)
    expect(insideWorkspace('src/a..b.ts', workspace)).toBe(true)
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
