import * as fs from 'node:fs'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpConfigStore } from './mcp-config.js'

vi.mock('node:fs', { spy: true })

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'harness-mcp-config-'))
  roots.push(root)
  const project = path.join(root, 'project')
  mkdirSync(project)
  const location = path.join(root, 'config', 'mcp.json')
  return { project, location, store: new McpConfigStore(location) }
}

describe('project MCP config', () => {
  it('adds, updates, and removes one project without disturbing another', () => {
    const { project, location, store } = setup()
    const otherProject = path.join(path.dirname(project), 'other')
    mkdirSync(otherProject)

    store.add('codex', otherProject, { id: 'other', enabled: false })
    store.add('codex', project, {
      id: 'docs',
      enabled: true,
      transport: { type: 'http', url: 'https://example.com/mcp' },
    })
    store.update('codex', project, { id: 'docs', enabled: false })

    expect(store.list('codex', project)).toEqual([{ id: 'docs', enabled: false }])
    expect(() => store.add('codex', project, { id: 'docs', enabled: false })).toThrow(
      'already exists',
    )

    store.remove('codex', project, 'docs')
    expect(store.list('codex', project)).toEqual([])
    expect(store.list('codex', otherProject)).toEqual([{ id: 'other', enabled: false }])
    expect(readFileSync(location, 'utf8')).not.toContain('example.com')
  })

  it('skips malformed entries but parks the original before rewriting', () => {
    const { project, location, store } = setup()
    mkdirSync(path.dirname(location))
    writeFileSync(
      location,
      '{"version":1,"projects":{"bad":{"codex":{"x":{"id":"y","enabled":false}}}}}',
    )

    // The bad entry must not brick every MCP operation…
    expect(store.list('codex', project)).toEqual([])

    // …and the first rewrite must keep the hand-edited original around.
    store.add('codex', project, { id: 'fresh', enabled: false })
    const backups = readdirSync(path.dirname(location)).filter((name) => name.includes('.invalid-'))
    expect(backups).toHaveLength(1)
    expect(store.list('codex', project)).toEqual([{ id: 'fresh', enabled: false }])
  })

  it('reads a file that does not parse as empty and parks it before rewriting', () => {
    const { project, location, store } = setup()
    mkdirSync(path.dirname(location))
    const broken = '{"version":1,"projects":{},}'
    writeFileSync(location, broken)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(store.list('codex', project)).toEqual([])

    store.add('codex', project, { id: 'fresh', enabled: false })
    const backups = readdirSync(path.dirname(location)).filter((name) => name.includes('.invalid-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(path.join(path.dirname(location), backups[0]!), 'utf8')).toBe(broken)
    expect(store.list('codex', project)).toEqual([{ id: 'fresh', enabled: false }])
  })

  it('reads a file saved with a byte order mark', () => {
    const { project, location, store } = setup()
    store.add('codex', project, { id: 'docs', enabled: false })
    writeFileSync(location, `﻿${readFileSync(location, 'utf8')}`)

    expect(new McpConfigStore(location).list('codex', project)).toEqual([
      { id: 'docs', enabled: false },
    ])
  })

  it('keeps provider blocks this build does not ship when it saves', () => {
    const { project, location, store } = setup()
    mkdirSync(path.dirname(location))
    const projectKey = fs.realpathSync.native(project)
    const unsupported = { docs: { id: 'docs', enabled: true, futureField: ['kept'] } }
    writeFileSync(
      location,
      JSON.stringify({
        version: 1,
        projects: { [projectKey]: { 'future-provider': unsupported } },
      }),
    )

    store.add('codex', project, { id: 'fresh', enabled: false })
    store.remove('codex', project, 'fresh')

    const saved = JSON.parse(readFileSync(location, 'utf8')) as {
      projects: Record<string, Record<string, unknown>>
    }
    expect(saved.projects[projectKey]).toEqual({ 'future-provider': unsupported })
    expect(
      readdirSync(path.dirname(location)).filter((name) => name.includes('.invalid-')),
    ).toEqual([])
  })

  it('leaves the active file in place when a repairing save fails', () => {
    const { project, location, store } = setup()
    mkdirSync(path.dirname(location))
    const original = '{"version":1,"projects":{"bad":{"codex":{"x":{"id":"y","enabled":false}}}}}'
    writeFileSync(location, original)
    store.list('codex', project)
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    })

    expect(() => store.add('codex', project, { id: 'fresh', enabled: false })).toThrow(
      'no space left',
    )

    expect(readFileSync(location, 'utf8')).toBe(original)
    store.add('codex', project, { id: 'fresh', enabled: false })
    expect(
      readdirSync(path.dirname(location)).filter((name) => name.includes('.invalid-')),
    ).toHaveLength(1)
  })

  it('treats inherited object names as ordinary server IDs', () => {
    const { project, location } = setup()
    const store = new McpConfigStore(location)
    store.add('codex', project, { id: 'constructor', enabled: false })
    store.add('codex', project, { id: '__proto__', enabled: false })
    expect(() => store.update('codex', project, { id: 'toString', enabled: false })).toThrow(
      'does not exist',
    )

    const reloaded = new McpConfigStore(location)
    expect(reloaded.list('codex', project)).toEqual([
      { id: 'constructor', enabled: false },
      { id: '__proto__', enabled: false },
    ])
    expect(Object.getPrototypeOf(reloaded.list('codex', project)[1])).toBe(Object.prototype)
  })

  it('keeps an unsupported block under a "__proto__" project key off Object.prototype', () => {
    const { project, location, store } = setup()
    mkdirSync(path.dirname(location))
    const blocks = '{"future-provider":{"docs":{"id":"docs"}},"later-provider":{}}'
    writeFileSync(location, `{"version":1,"projects":{"__proto__":${blocks}}}`)
    try {
      store.add('codex', project, { id: 'fresh', enabled: false })
      expect(Object.hasOwn(Object.prototype, 'future-provider')).toBe(false)
      expect(Object.hasOwn(Object.prototype, 'later-provider')).toBe(false)
      const saved = JSON.parse(readFileSync(location, 'utf8')) as {
        projects: Record<string, unknown>
      }
      expect(Object.getOwnPropertyDescriptor(saved.projects, '__proto__')?.value).toEqual(
        JSON.parse(blocks),
      )
    } finally {
      // A frozen prototype rejects the delete; never let cleanup hide the assertion.
      for (const key of ['future-provider', 'later-provider'])
        Reflect.deleteProperty(Object.prototype, key)
    }
  })

  it('reloads hand edits after the short read cache expires', () => {
    const { project, location } = setup()
    let now = 1_000
    const store = new McpConfigStore(location, () => now)
    store.add('codex', project, {
      id: 'docs',
      enabled: true,
      transport: { type: 'http', url: 'https://example.com/mcp' },
    })
    expect(store.list('codex', project)).toEqual([
      {
        id: 'docs',
        enabled: true,
        transport: { type: 'http', url: 'https://example.com/mcp' },
      },
    ])

    const edited = JSON.parse(readFileSync(location, 'utf8')) as {
      projects: Record<string, { codex: Record<string, { id: string; enabled: boolean }> }>
    }
    const projectKey = Object.keys(edited.projects)[0]!
    edited.projects[projectKey]!.codex['docs']!.enabled = false
    writeFileSync(location, JSON.stringify(edited))

    expect(store.list('codex', project)[0]?.enabled).toBe(true)
    now += 101
    expect(store.list('codex', project)[0]?.enabled).toBe(false)
  })

  it('merges app writes with hand edits even inside the read cache window', () => {
    const { project, location, store } = setup()
    store.add('codex', project, { id: 'docs', enabled: false })
    store.list('codex', project)

    const edited = JSON.parse(readFileSync(location, 'utf8')) as {
      projects: Record<string, { codex: Record<string, { id: string; enabled: boolean }> }>
    }
    const projectKey = Object.keys(edited.projects)[0]!
    edited.projects[projectKey]!.codex['external'] = { id: 'external', enabled: false }
    writeFileSync(location, JSON.stringify(edited))
    store.add('codex', project, { id: 'fresh', enabled: false })

    expect(store.list('codex', project).map(({ id }) => id)).toEqual(['docs', 'external', 'fresh'])
  })
})
