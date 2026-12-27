import type { AgentSkillsState, HostMessage } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { Skill, SkillCapabilities } from '../core/dev-mcp'
import type { RosterStore, Source } from '../core/types'
import { createSkillsService, skillOf } from './service'

const ALL: SkillCapabilities = { inventory: true, configure: true, install: true }

const RELEASE: Skill = {
  id: 'release',
  name: 'release-notes',
  displayName: 'Release notes',
  description: 'Writes release notes from the commits since the last tag',
  source: { type: 'folder', path: 'D:\\app\\.agents\\skills\\release-notes' },
  scope: 'project',
  enabled: true,
  dependencyErrors: [],
}
const MINE: Skill = { ...RELEASE, id: 'mine', name: 'mine', scope: 'user' }
const MANAGED: Skill = { ...RELEASE, id: 'managed', scope: 'system', source: { type: 'provider' } }
const TASTE: Skill = {
  ...RELEASE,
  id: 'tastecode:design-taste',
  name: 'design-taste',
  displayName: 'Design Taste',
  scope: 'system',
  source: { type: 'folder', path: 'C:\\TasteCode\\skills\\design-taste' },
}

function source(id: string, name: string): Source {
  return {
    id,
    ref: { provider: id as Source['ref']['provider'] },
    name,
    installed: true,
    auth: 'authenticated',
    capabilities: undefined,
    models: [],
    modelsState: 'ready',
  }
}

function roster(active: Record<string, string> = {}): RosterStore {
  const all = [source('codex', 'Codex'), source('claude-code', 'Claude Code')]
  return {
    known: true,
    sources: () => all,
    source: (id) => all.find((one) => one.id === id),
    defaults: () => undefined,
    activeAccount: (provider) => active[provider],
    subscribe: () => () => {},
  }
}

function setup(
  resolver: TestRequestResolver,
  pickFolder?: () => Promise<string | undefined>,
  active: Record<string, string> = {},
) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: AgentSkillsState[] = []
  const done: Extract<HostMessage, { type: 'agentSkills.done' }>[] = []
  const skills = createSkillsService({
    connection,
    roster: roster(active),
    emit: (message: HostMessage) => {
      if (message.type === 'agentSkills.state') said.push(message.skills)
      if (message.type === 'agentSkills.done') done.push(message)
    },
    ...(pickFolder ? { pickFolder } : {}),
  })
  connection.connect()
  return {
    transport,
    skills,
    said,
    done,
    last: () => said.at(-1)!,
    calls: () => transport.requests.map((request) => request.method),
    params: (method: string) =>
      transport.requests.filter((request) => request.method === method).map((one) => one.params),
  }
}

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

const list = (
  skills: Skill[],
  capabilities = ALL,
  errors: { path: string; message: string }[] = [],
) => ({
  capabilities,
  skills,
  errors,
})

describe('skillOf', () => {
  it('names a skill by its display name and keeps its folder and what it lacks', () => {
    expect(
      skillOf({ ...RELEASE, dependencyErrors: [{ dependency: 'gh', message: 'not installed' }] }),
    ).toEqual({
      id: 'release',
      name: 'Release notes',
      description: 'Writes release notes from the commits since the last tag',
      path: 'D:\\app\\.agents\\skills\\release-notes',
      scope: 'project',
      on: true,
      missing: [{ dependency: 'gh', message: 'not installed' }],
    })
    expect(skillOf(MANAGED).path).toBeUndefined()
  })
})

describe('the skills half of the engine', () => {
  it('lists the project’s skills, the user’s and TasteCode’s own, and what couldn’t be read', async () => {
    const t = setup(() =>
      list([RELEASE, MINE, MANAGED, TASTE], ALL, [
        { path: 'D:\\app\\.agents\\skills\\broken\\SKILL.md', message: 'No name in it' },
      ]),
    )
    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app' })
    await settle()
    expect(t.last()).toMatchObject({
      agent: 'codex',
      known: true,
      listed: true,
      can: { toggle: true, install: true },
      picker: false,
      problems: [{ path: 'D:\\app\\.agents\\skills\\broken\\SKILL.md', message: 'No name in it' }],
    })
    expect(t.last().skills.map((one) => one.id)).toEqual(['release', 'mine'])
    expect(t.last().included.map((one) => one.name)).toEqual(['Design Taste'])
    expect(t.params('skills.list')).toEqual([{ provider: 'codex', projectPath: 'D:\\app' }])
  })

  it('still lists TasteCode’s own for an agent that can’t list its skills', async () => {
    const t = setup(() => list([TASTE], { inventory: false, configure: false, install: false }))
    t.skills.handle({ type: 'agentSkills.watch', agent: 'claude-code', cwd: 'D:\\app' })
    await settle()
    expect(t.last()).toMatchObject({
      agent: 'claude-code',
      listed: false,
      can: { toggle: false, install: false },
      skills: [],
    })
    expect(t.last().included).toHaveLength(1)
  })

  it('turns a skill off, and keeps that ahead of a list read before the answer', async () => {
    let stale: (value: unknown) => void = () => {}
    let reads = 0
    const t = setup((method) => {
      if (method === 'skills.list') {
        reads += 1
        return reads === 1 ? list([RELEASE]) : new Promise((resolve) => (stale = resolve))
      }
      if (method === 'skills.setEnabled') return { enabled: false }
      return {}
    })
    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app' })
    await settle()
    t.skills.handle({ type: 'agentSkills.refresh' })
    t.skills.handle({
      type: 'agentSkills.setEnabled',
      id: 's',
      agent: 'codex',
      cwd: 'D:\\app',
      skill: 'release',
      on: false,
    })
    await settle()
    stale(list([RELEASE]))
    await settle()
    expect(t.params('skills.setEnabled')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', skillId: 'release', enabled: false },
    ])
    expect(t.done).toEqual([{ type: 'agentSkills.done', id: 's', ok: true }])
    expect(t.last().skills[0]!.on).toBe(false)
    expect(t.last().loading).toBe(false)
  })

  it('lists and switches the skills of the account new chats start on, or of the one asked for', async () => {
    const t = setup(
      (method) => {
        if (method === 'skills.list') return list([RELEASE])
        if (method === 'skills.setEnabled') return { enabled: false }
        return {}
      },
      undefined,
      { codex: 'work' },
    )
    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app' })
    await settle()
    expect(t.params('skills.list')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', accountId: 'work' },
    ])
    expect(t.last().account).toBe('work')
    t.skills.handle({
      type: 'agentSkills.setEnabled',
      id: 's',
      agent: 'codex',
      cwd: 'D:\\app',
      skill: 'release',
      on: false,
    })
    await settle()
    expect(t.params('skills.setEnabled')).toEqual([
      {
        provider: 'codex',
        projectPath: 'D:\\app',
        skillId: 'release',
        enabled: false,
        accountId: 'work',
      },
    ])
    expect(t.last().skills[0]!.on).toBe(false)

    // Another account's change leaves this list; one that names none may be this one's too.
    t.transport.emit('skills.changed', {
      provider: 'codex',
      projectPath: 'D:\\app',
      accountId: 'other',
    })
    await settle()
    expect(t.params('skills.list')).toHaveLength(1)
    t.transport.emit('skills.changed', { provider: 'codex', projectPath: 'D:\\app' })
    await settle()
    expect(t.params('skills.list')).toHaveLength(2)

    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app', account: 'default' })
    await settle()
    expect(t.params('skills.list').at(-1)).toEqual({ provider: 'codex', projectPath: 'D:\\app' })
    expect(t.last()).not.toHaveProperty('account')
  })

  it('says why a switch didn’t turn', async () => {
    const t = setup((method) => {
      if (method === 'skills.list') return list([TASTE])
      throw new Error('Skills included with TasteCode cannot be turned off yet.')
    })
    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app' })
    await settle()
    t.skills.handle({
      type: 'agentSkills.setEnabled',
      id: 's',
      agent: 'codex',
      cwd: 'D:\\app',
      skill: TASTE.id,
      on: false,
    })
    await settle()
    expect(t.done).toEqual([
      {
        type: 'agentSkills.done',
        id: 's',
        ok: false,
        error: 'Skills included with TasteCode cannot be turned off yet.',
      },
    ])
  })

  it('installs from the folder the desktop’s picker gives, and nothing when it’s closed', async () => {
    const picked = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('E:\\skills\\review')
    const REVIEW: Skill = {
      id: 'review',
      name: 'review',
      description: 'Reviews a change',
      source: { type: 'folder', path: 'D:\app\.agents\skills\review' },
      scope: 'project',
      enabled: true,
      dependencyErrors: [],
    }
    const t = setup((method) => {
      if (method === 'skills.list') return list([RELEASE])
      if (method === 'skills.installFromFolder') return { skill: REVIEW }
      return {}
    }, picked)
    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app' })
    await settle()
    expect(t.last().picker).toBe(true)
    t.skills.handle({ type: 'agentSkills.install', id: 'i1', agent: 'codex', cwd: 'D:\\app' })
    await settle()
    expect(t.done).toEqual([{ type: 'agentSkills.done', id: 'i1', ok: true }])
    expect(t.calls()).not.toContain('skills.installFromFolder')
    t.skills.handle({ type: 'agentSkills.install', id: 'i2', agent: 'codex', cwd: 'D:\\app' })
    await settle()
    expect(t.params('skills.installFromFolder')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', folderPath: 'E:\\skills\\review' },
    ])
    expect(t.done.at(-1)).toEqual({ type: 'agentSkills.done', id: 'i2', ok: true, name: 'review' })
    expect(t.last().skills.map((one) => one.id)).toEqual(['release', 'review'])
  })

  it('installs from a typed folder where there’s no picker, and says why not', async () => {
    const t = setup((method) => {
      if (method === 'skills.list') return list([])
      throw new Error('Provider did not discover the installed skill')
    })
    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app' })
    await settle()
    t.skills.handle({
      type: 'agentSkills.install',
      id: 'i',
      agent: 'codex',
      cwd: 'D:\\app',
      folder: ' E:\\skills\\empty ',
    })
    await settle()
    expect(t.params('skills.installFromFolder')).toEqual([
      { provider: 'codex', projectPath: 'D:\\app', folderPath: 'E:\\skills\\empty' },
    ])
    expect(t.done).toEqual([
      {
        type: 'agentSkills.done',
        id: 'i',
        ok: false,
        error: 'Provider did not discover the installed skill',
      },
    ])
  })

  it('reads again on a push for the list shown and after a reconnect, and says why a read failed', async () => {
    let fail = false
    const t = setup(() => {
      if (fail) throw new Error('Codex didn’t answer')
      return list([RELEASE])
    })
    t.skills.handle({ type: 'agentSkills.watch', cwd: 'D:\\app' })
    await settle()
    t.transport.emit('skills.changed', { provider: 'claude-code', projectPath: 'D:\\app' })
    await settle()
    expect(t.calls()).toEqual(['skills.list'])
    fail = true
    t.transport.emit('skills.changed', { provider: 'codex', projectPath: 'D:\\app' })
    await settle()
    expect(t.last()).toMatchObject({ known: true, error: 'Codex didn’t answer' })
    fail = false
    t.transport.emitState('reconnecting')
    t.transport.emitState('open')
    await settle()
    expect(t.calls().filter((one) => one === 'skills.list')).toHaveLength(3)
    expect(t.last().error).toBeUndefined()
  })
})
