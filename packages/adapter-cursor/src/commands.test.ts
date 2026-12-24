import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listCursorCommands } from './commands.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readdir: vi.fn(actual.readdir), readFile: vi.fn(actual.readFile) }
})

const roots: string[] = []

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'cursor-commands-'))
  roots.push(root)
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, ...file.split('/'))
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Cursor commands', () => {
  it.skipIf(!canCreateSymlinks())(
    "follows a project's links on this computer, never to another",
    async () => {
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      const project = tree({
        'shared/review.md': 'Review the diff',
        '.claude/notes.md': '',
        '.cursor/commands/own.md': 'Own',
      })
      const commands = path.join(project, '.cursor', 'commands')
      symlinkSync(path.join(project, 'shared'), path.join(project, '.claude', 'commands'), 'dir')
      symlinkSync(path.join(share, 'away.md'), path.join(commands, 'away.md'), 'file')
      symlinkSync(share, path.join(project, '.cursor', 'skills'), 'dir')
      vi.mocked(readdir).mockClear()
      vi.mocked(readFile).mockClear()

      const listed = await listCursorCommands(project, { home: tree({}) })
      expect(listed.map((command) => command.name)).toEqual(['review', 'own'])
      expect(vi.mocked(readFile).mock.calls.map(([asked]) => asked)).not.toContain(
        path.join(commands, 'away.md'),
      )
      expect(vi.mocked(readdir).mock.calls.map(([asked]) => asked)).not.toContain(
        path.join(project, '.cursor', 'skills'),
      )
    },
  )

  it('lists custom commands from the folders cursor-agent reads, later folders winning', async () => {
    const project = tree({
      '.claude/commands/release.md': '# Draft release notes\n\nRead the merged PRs.',
      '.cursor/commands/review.md': 'Review the diff\nCheck tests too.',
      '.cursor/commands/has space.md': 'Not invocable',
      '.cursor/commands/notes.txt': 'Not a command',
      '.cursor/commands/empty.md': '',
    })
    const home = tree({ '.cursor/commands/review.md': '## Review like the team does' })

    await expect(listCursorCommands(project, { home })).resolves.toEqual([
      { name: 'release', description: 'Draft release notes', source: 'custom' },
      { name: 'review', description: 'Review like the team does', source: 'custom' },
    ])
  })

  it('lists skills under their folder names with the description Cursor shows', async () => {
    const project = tree({
      '.agents/skills/pdf/SKILL.md': '---\nname: PDF tools\ndescription: "Read PDFs"\n---\n# x',
      '.cursor/skills/plain/SKILL.md': '---\nname: plain\n---\n\n# Plain skill\n\nBody',
      '.cursor/skills/hidden/SKILL.md': '---\nuser-invocable: false\n---\nHidden',
      '.codex/skills/skill-creator/SKILL.md': '---\ndescription: Codex system skill\n---\n',
      '.claude/skills/a/lint/SKILL.md': '---\ndescription: A lint\n---\n',
      '.claude/skills/b/lint/SKILL.md': '---\ndescription: B lint\n---\n',
    })
    const home = tree({
      '.cursor/skills-cursor/canvas/SKILL.md': '---\ndescription: Draw on a canvas\n---\n',
    })

    await expect(listCursorCommands(project, { home })).resolves.toEqual([
      { name: 'canvas', description: 'Draw on a canvas', kind: 'skill', source: 'builtin' },
      { name: 'a-lint', description: 'A lint', kind: 'skill', source: 'custom' },
      { name: 'b-lint', description: 'B lint', kind: 'skill', source: 'custom' },
      { name: 'pdf', description: 'Read PDFs', kind: 'skill', source: 'custom' },
      { name: 'plain', description: 'Plain skill', kind: 'skill', source: 'custom' },
    ])
  })

  it('lists nothing for a project and home without these folders', async () => {
    const empty = tree({})
    await expect(listCursorCommands(empty, { home: empty })).resolves.toEqual([])
  })
})
