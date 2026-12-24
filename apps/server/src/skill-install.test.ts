import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { realpath } from 'node:fs/promises'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { insideSkillFolder, installLocalSkill, sameSkillFolder } from './skill-install.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, realpath: vi.fn(actual.realpath) }
})

const roots: string[] = []

function temporary(name: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), `harness-${name}-`))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('local skill installation', () => {
  it('copies a valid skill without overwriting a conflict', async () => {
    const project = temporary('project')
    const source = path.join(temporary('source'), 'review-skill')
    mkdirSync(path.join(source, 'references'), { recursive: true })
    writeFileSync(path.join(source, 'SKILL.md'), '---\nname: review-skill\n---\n')
    writeFileSync(path.join(source, 'references', 'notes.md'), 'notes')

    const destination = await installLocalSkill(project, source)

    expect(readFileSync(path.join(destination, 'references', 'notes.md'), 'utf8')).toBe('notes')
    await expect(installLocalSkill(project, source)).rejects.toThrow(
      'project skill "review-skill" already exists',
    )
  })

  it.skipIf(!canCreateSymlinks())(
    'refuses a link to another computer before it looks there',
    async () => {
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      const project = temporary('project')
      const source = path.join(temporary('source'), 'away-skill')
      mkdirSync(source, { recursive: true })
      writeFileSync(path.join(source, 'SKILL.md'), '---\nname: away-skill\n---\n')
      symlinkSync(share, path.join(source, 'away'), 'dir')
      vi.mocked(realpath).mockClear()
      await expect(installLocalSkill(project, source)).rejects.toThrow('symlink outside')

      rmSync(path.join(source, 'away'))
      symlinkSync(share, path.join(project, '.agents'), 'dir')
      await expect(installLocalSkill(project, source)).rejects.toThrow('outside the project')
      const looked = vi.mocked(realpath).mock.calls.map(([asked]) => path.basename(String(asked)))
      expect(looked).not.toContain('away')
      expect(looked).not.toContain('.agents')
    },
  )

  it('rejects a symlink that escapes the selected folder', async () => {
    const project = temporary('project')
    const source = path.join(temporary('source'), 'unsafe-skill')
    const outside = temporary('outside')
    mkdirSync(source, { recursive: true })
    writeFileSync(path.join(source, 'SKILL.md'), '---\nname: unsafe-skill\n---\n')
    symlinkSync(
      outside,
      path.join(source, 'outside'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )

    await expect(installLocalSkill(project, source)).rejects.toThrow(
      'skill folder contains a symlink outside the selected folder',
    )
    expect(() =>
      readFileSync(path.join(project, '.agents', 'skills', 'unsafe-skill', 'SKILL.md')),
    ).toThrow()
  })
})

describe('installed skill folder identity', () => {
  it('matches another spelling of the same folder without matching a sibling', () => {
    const root = temporary('identity')
    const installed = path.join(root, 'installed')
    const sibling = path.join(root, 'installed-copy')
    mkdirSync(installed)
    mkdirSync(sibling)
    const alias = path.join(root, 'alias')
    symlinkSync(installed, alias, process.platform === 'win32' ? 'junction' : 'dir')

    expect(sameSkillFolder(alias, installed)).toBe(true)
    expect(sameSkillFolder(sibling, installed)).toBe(false)
    expect(insideSkillFolder(path.join(alias, 'nested', 'SKILL.md'), installed)).toBe(true)
    expect(insideSkillFolder(path.join(sibling, 'SKILL.md'), installed)).toBe(false)
    const recased = installed.toUpperCase()
    if (existsSync(recased)) expect(sameSkillFolder(recased, installed)).toBe(true)
  })
})
