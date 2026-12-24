import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { listLocalSkills, mergeSkills, projectSkillsDir, userSkillsDir } from './skill-inventory.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, stat: vi.fn(actual.stat) }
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

describe('local skill inventory', () => {
  it('names project and user Agent Skills from SKILL.md frontmatter', async () => {
    const project = temporary('project')
    const homeSkills = path.join(temporary('home'), '.agents', 'skills')
    writeSkill(path.join(projectSkillsDir(project), 'docs'), {
      name: 'docs',
      description: 'Read product documentation',
    })
    writeSkill(path.join(homeSkills, 'animate'), {
      name: 'animate',
      description: 'Build an animation from scratch',
    })

    await expect(listLocalSkills(project, { userSkillsDir: homeSkills })).resolves.toEqual({
      skills: [
        {
          id: path.join(projectSkillsDir(project), 'docs', 'SKILL.md'),
          name: 'docs',
          description: 'Read product documentation',
          source: { type: 'folder', path: path.join(projectSkillsDir(project), 'docs') },
          scope: 'project',
          enabled: true,
          dependencyErrors: [],
        },
        {
          id: path.join(homeSkills, 'animate', 'SKILL.md'),
          name: 'animate',
          description: 'Build an animation from scratch',
          source: { type: 'folder', path: path.join(homeSkills, 'animate') },
          scope: 'user',
          enabled: true,
          dependencyErrors: [],
        },
      ],
      errors: [],
    })
  })

  it('uses the folder name when frontmatter has no name', async () => {
    const project = temporary('project')
    const homeSkills = path.join(temporary('home'), '.agents', 'skills')
    writeSkill(
      path.join(homeSkills, 'review-animations'),
      '---\ndescription: Critique motion.\n---\n',
    )

    const inventory = await listLocalSkills(project, { userSkillsDir: homeSkills })
    expect(inventory.skills).toEqual([
      expect.objectContaining({
        name: 'review-animations',
        description: 'Critique motion.',
        scope: 'user',
      }),
    ])
  })

  it('reads the name and description of a SKILL.md saved with a byte order mark', async () => {
    const project = temporary('project')
    const homeSkills = path.join(temporary('home'), '.agents', 'skills')
    // Notepad and PowerShell 5 save UTF-8 this way, with Windows line endings.
    writeSkill(
      path.join(homeSkills, 'folder-name'),
      '﻿---\r\nname: review-animations\r\ndescription: Critique motion.\r\n---\r\nBody\r\n',
    )

    const inventory = await listLocalSkills(project, { userSkillsDir: homeSkills })
    expect(inventory.skills).toEqual([
      expect.objectContaining({ name: 'review-animations', description: 'Critique motion.' }),
    ])
  })

  it('keeps hyphenated frontmatter keys out of the description', async () => {
    const project = temporary('project')
    const homeSkills = path.join(temporary('home'), '.agents', 'skills')
    writeSkill(
      path.join(homeSkills, 'pdf'),
      '---\nname: pdf\ndescription: Fill PDF forms\nallowed-tools:\n  - Bash\n  - Read\n---\nBody\n',
    )

    const inventory = await listLocalSkills(project, { userSkillsDir: homeSkills })
    expect(inventory.skills).toEqual([
      expect.objectContaining({ name: 'pdf', description: 'Fill PDF forms' }),
    ])
  })

  it.each(['>-', '>', '|', '|+', '>2'])(
    'folds a %s block scalar description without its indicator',
    async (indicator) => {
      const project = temporary('project')
      const homeSkills = path.join(temporary('home'), '.agents', 'skills')
      writeSkill(
        path.join(homeSkills, 'pdf'),
        `---\nname: pdf\ndescription: ${indicator}\n  Fill PDF forms\n  and merge them\n---\n`,
      )

      const inventory = await listLocalSkills(project, { userSkillsDir: homeSkills })
      expect(inventory.skills).toEqual([
        expect.objectContaining({ description: 'Fill PDF forms and merge them' }),
      ])
    },
  )

  it('skips missing skill roots without reporting an error', async () => {
    const project = temporary('project')
    await expect(
      listLocalSkills(project, { userSkillsDir: path.join(project, 'missing-user-skills') }),
    ).resolves.toEqual({ skills: [], errors: [] })
  })

  it.skipIf(!canCreateSymlinks())(
    "follows a project skill's link on this computer, not one to a network place",
    async () => {
      const project = temporary('project')
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      const skills = projectSkillsDir(project)
      writeSkill(path.join(project, 'shared', 'docs'), { name: 'docs', description: 'Read docs' })
      mkdirSync(path.join(skills, 'file'), { recursive: true })
      symlinkSync(path.join('..', '..', 'shared', 'docs'), path.join(skills, 'docs'), 'dir')
      symlinkSync(share, path.join(skills, 'folder'), 'dir')
      symlinkSync(path.join(share, 'SKILL.md'), path.join(skills, 'file', 'SKILL.md'), 'file')
      vi.mocked(stat).mockClear()

      const listed = await listLocalSkills(project, { userSkillsDir: path.join(project, 'none') })
      expect(listed.skills.map((skill) => skill.name)).toEqual(['docs'])
      expect(listed.errors.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
        { path: path.join(skills, 'file', 'SKILL.md'), message: 'Skill folder could not be read' },
        { path: path.join(skills, 'folder'), message: 'Skill folder could not be read' },
      ])
      const looked = vi.mocked(stat).mock.calls.map(([asked]) => asked)
      expect(looked).toContain(path.join(skills, 'docs'))
      expect(looked).not.toContain(path.join(skills, 'folder'))
      expect(looked).not.toContain(path.join(skills, 'file', 'SKILL.md'))
    },
  )

  it('keeps vendor skills first when merging a local inventory', () => {
    const vendor = {
      id: '/repo/.agents/skills/docs/SKILL.md',
      name: 'docs',
      description: 'Vendor docs',
      source: { type: 'folder' as const, path: '/repo/.agents/skills/docs' },
      scope: 'project' as const,
      enabled: false,
      dependencyErrors: [],
    }
    const local = {
      ...vendor,
      description: 'Disk docs',
      enabled: true,
    }
    const extra = {
      id: '/home/.agents/skills/animate/SKILL.md',
      name: 'animate',
      description: 'Build motion',
      source: { type: 'folder' as const, path: '/home/.agents/skills/animate' },
      scope: 'user' as const,
      enabled: true,
      dependencyErrors: [],
    }

    expect(mergeSkills([vendor], [local, extra])).toEqual([vendor, extra])
  })
})

describe('skill locations', () => {
  it('keeps user skills under the shared Agent Skills home', () => {
    expect(userSkillsDir('/Users/me')).toBe(path.join('/Users/me', '.agents', 'skills'))
  })
})

function writeSkill(folder: string, body: { name: string; description: string } | string): void {
  mkdirSync(folder, { recursive: true })
  const markdown =
    typeof body === 'string'
      ? body
      : `---\nname: ${body.name}\ndescription: ${body.description}\n---\n`
  writeFileSync(path.join(folder, 'SKILL.md'), markdown)
}
