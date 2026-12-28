import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listClaudeLocalCommands, listClaudeSkills } from './local-commands.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readdir: vi.fn(actual.readdir), readFile: vi.fn(actual.readFile) }
})

describe('Claude Code skills and commands read from files', () => {
  let root: string
  let home: string
  let config: string
  let project: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'claude-local-commands-'))
    home = path.join(root, 'home')
    config = path.join(home, '.claude')
    project = path.join(root, 'project')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function file(target: string, content: string) {
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }

  it.skipIf(!canCreateSymlinks())(
    "follows a project's links on this computer, never to another",
    async () => {
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      await file(path.join(root, 'shared', 'review.md'), 'Review the diff')
      const skill = path.join(project, '.claude', 'skills', 'away')
      await mkdir(skill, { recursive: true })
      await symlink(path.join(root, 'shared'), path.join(project, '.claude', 'commands'), 'dir')
      await symlink(path.join(share, 'SKILL.md'), path.join(skill, 'SKILL.md'), 'file')
      const other = path.join(root, 'other')
      await mkdir(path.join(other, '.claude'), { recursive: true })
      await symlink(share, path.join(other, '.claude', 'skills'), 'dir')
      vi.mocked(readdir).mockClear()
      vi.mocked(readFile).mockClear()

      const options = { environment: {}, home }
      const names = (await listClaudeLocalCommands(project, options)).map((one) => one.name)
      expect(names).toEqual(['review'])
      expect(await listClaudeLocalCommands(other, options)).toEqual([])
      expect(vi.mocked(readFile).mock.calls.map(([asked]) => asked)).not.toContain(
        path.join(skill, 'SKILL.md'),
      )
      expect(vi.mocked(readdir).mock.calls.map(([asked]) => asked)).not.toContain(
        path.join(other, '.claude', 'skills'),
      )
    },
  )

  it("lists the user's and the project's skills and commands without starting Claude", async () => {
    await file(
      path.join(config, 'skills', 'taste-pro', 'SKILL.md'),
      [
        '---',
        'name: taste-pro',
        'description: >-',
        '  Builds professional company websites',
        '  with real photographs.',
        'argument-hint: "<what to build>"',
        '---',
        '',
        '# taste-pro',
      ].join('\n'),
    )
    await file(path.join(config, 'skills', 'notes', 'README.md'), 'not a skill')
    await file(path.join(config, 'commands', 'ship.md'), '# Ship the branch\n\nSteps.')
    await file(
      path.join(project, '.claude', 'skills', 'local-review', 'SKILL.md'),
      '---\ndescription: Review this repo\n---\n',
    )
    await file(
      path.join(project, '.claude', 'commands', 'deploy.md'),
      "---\ndescription: 'Deploy to staging'\n---\nRun it.",
    )

    const commands = await listClaudeLocalCommands(project, { environment: {}, home })

    expect(commands).toEqual([
      { name: 'local-review', description: 'Review this repo', source: 'custom' },
      { name: 'deploy', description: 'Deploy to staging', source: 'custom' },
      {
        name: 'taste-pro',
        description: 'Builds professional company websites with real photographs.',
        argumentHint: '<what to build>',
        source: 'custom',
      },
      { name: 'ship', description: 'Ship the branch', source: 'custom' },
    ])
  })

  it("lets the project's skill win over the user's one of the same name", async () => {
    await file(
      path.join(config, 'skills', 'review', 'SKILL.md'),
      '---\ndescription: User review\n---\n',
    )
    await file(
      path.join(project, '.claude', 'skills', 'review', 'SKILL.md'),
      '---\ndescription: Project review\n---\n',
    )

    const commands = await listClaudeLocalCommands(project, { environment: {}, home })

    expect(commands).toEqual([{ name: 'review', description: 'Project review', source: 'custom' }])
  })

  it('leaves out a skill only Claude may start', async () => {
    await file(
      path.join(config, 'skills', 'internal', 'SKILL.md'),
      '---\ndescription: Background\nuser-invocable: false\n---\n',
    )

    expect(await listClaudeLocalCommands(project, { environment: {}, home })).toEqual([])
  })

  it('lists the skills and commands of plugins that are turned on, under the plugin name', async () => {
    const enabled = path.join(root, 'cache', 'design-taste', '0.5.0')
    const disabled = path.join(root, 'cache', 'other', '1.0.0')
    await file(
      path.join(config, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'design-taste@market': [{ scope: 'user', installPath: enabled }],
          'other@market': [{ scope: 'user', installPath: disabled }],
        },
      }),
    )
    await file(
      path.join(config, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'design-taste@market': true, 'other@market': false } }),
    )
    await file(
      path.join(enabled, 'skills', 'design-taste', 'SKILL.md'),
      '---\nname: design-taste\ndescription: Build pages\n---\n',
    )
    await file(path.join(enabled, 'commands', 'audit.md'), 'Audit a page')
    await file(path.join(disabled, 'skills', 'hidden', 'SKILL.md'), '---\ndescription: Off\n---\n')

    const commands = await listClaudeLocalCommands(project, { environment: {}, home })

    expect(commands).toEqual([
      {
        name: 'design-taste:design-taste',
        description: 'Build pages',
        source: 'plugin',
      },
      { name: 'design-taste:audit', description: 'Audit a page', source: 'plugin' },
    ])
  })

  it('reads the config folder CLAUDE_CONFIG_DIR names', async () => {
    const other = path.join(root, 'work-account')
    await file(path.join(other, 'skills', 'work', 'SKILL.md'), '---\ndescription: Work\n---\n')
    await file(path.join(config, 'skills', 'personal', 'SKILL.md'), '---\ndescription: Me\n---\n')

    const commands = await listClaudeLocalCommands(project, {
      environment: { CLAUDE_CONFIG_DIR: other },
      home,
    })

    expect(commands.map((command) => command.name)).toEqual(['work'])
  })

  it('answers an empty list when no folder exists', async () => {
    expect(await listClaudeLocalCommands(project, { environment: {}, home })).toEqual([])
  })

  it('lists the skills of the project, the user and the plugins that are on, with their folders', async () => {
    const plugin = path.join(root, 'plugins', 'market', 'taste')
    await file(
      path.join(project, '.claude', 'skills', 'release', 'SKILL.md'),
      '---\nname: release-notes\ndescription: Write release notes\n---\n',
    )
    // Only Claude itself may start this one: no slash command, but a skill.
    await file(
      path.join(config, 'skills', 'house-style', 'SKILL.md'),
      '---\ndescription: How we write\nuser-invocable: false\n---\n',
    )
    await file(
      path.join(config, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'taste@market': [{ installPath: plugin }] } }),
    )
    await file(
      path.join(config, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'taste@market': true } }),
    )
    await file(path.join(plugin, 'skills', 'pages', 'SKILL.md'), '# Build pages\n')
    await file(path.join(config, 'skills', 'empty', 'README.md'), 'Not a skill')

    const skills = await listClaudeSkills(project, { environment: {}, home })

    expect(skills.map(({ name, scope, description }) => [name, scope, description])).toEqual([
      ['release-notes', 'project', 'Write release notes'],
      ['house-style', 'user', 'How we write'],
      ['taste:pages', 'user', 'Build pages'],
    ])
    expect(skills[1]).toMatchObject({
      id: path.join(config, 'skills', 'house-style', 'SKILL.md'),
      source: { type: 'folder', path: path.join(config, 'skills', 'house-style') },
      enabled: true,
    })
  })

  it.skipIf(!canCreateSymlinks())(
    'lists a skill that is a link to a folder elsewhere',
    async () => {
      const kept = path.join(home, '.agents', 'skills', 'animate')
      await file(path.join(kept, 'SKILL.md'), '---\ndescription: Animate\n---\n')
      await mkdir(path.join(config, 'skills'), { recursive: true })
      await symlink(kept, path.join(config, 'skills', 'animate'), 'dir')

      const skills = await listClaudeSkills(project, { environment: {}, home })

      expect(skills.map(({ name, scope }) => [name, scope])).toEqual([['animate', 'user']])
    },
  )

  it('lists the skills of the claude.ai account that is signed in, not of one before it', async () => {
    const synced = path.join(config, 'skills', 'synced')
    await file(path.join(synced, 'org-1_me', 'pdf', 'SKILL.md'), '---\ndescription: PDFs\n---\n')
    await file(path.join(synced, 'org-2_old', 'docs', 'SKILL.md'), '---\ndescription: Docs\n---\n')
    const names = async () =>
      (await listClaudeSkills(project, { environment: {}, home })).map(({ name }) => name)
    expect(await names()).toEqual([])

    const signedIn = (organizationUuid: string) =>
      file(
        path.join(home, '.claude.json'),
        JSON.stringify({ oauthAccount: { accountUuid: 'me', organizationUuid } }),
      )
    await signedIn('org-1')
    expect(await names()).toEqual(['pdf'])
    // An id that isn't one names no folder.
    await signedIn('../synced/org-2_old')
    expect(await names()).toEqual([])
  })
})
