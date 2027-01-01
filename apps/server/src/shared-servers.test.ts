import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { McpKey, ProviderId, SharedMcpServer } from '@harness/contracts'
import { McpConfigStore } from './mcp-config.js'
import { SharedMcpServers, assertNotShared, type KeyVault } from './shared-servers.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const SECRET = 'example-key-0123456789'
const KEY: McpKey = { header: 'Authorization', value: `Bearer ${SECRET}` }
const GITHUB: SharedMcpServer = {
  id: 'syntax-github',
  displayName: 'GitHub',
  enabled: true,
  for: [{ provider: 'claude-code' }],
  transport: { type: 'http', url: 'https://api.example.test/mcp/' },
}
const keepsKeys = (provider: ProviderId) => provider === 'claude-code' || provider === 'codex'

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-shared-servers-'))
  roots.push(root)
  const keys = new Map<string, string>()
  const steps: string[] = []
  const vault = {
    read: vi.fn<KeyVault['read']>((reference) => {
      const value = keys.get(reference)
      if (value === undefined) throw new Error('not there')
      return value
    }),
    write: vi.fn<KeyVault['write']>((reference, value) => {
      steps.push('write')
      keys.set(reference, value)
    }),
    erase: vi.fn<KeyVault['erase']>((reference) => {
      steps.push('erase')
      keys.delete(reference)
    }),
  }
  const config = new McpConfigStore(path.join(root, 'mcp.json'))
  const setShared = config.setShared.bind(config)
  const saved = vi.spyOn(config, 'setShared').mockImplementation((id, server) => {
    steps.push('save')
    setShared(id, server)
  })
  const logs: string[] = []
  const shared = new SharedMcpServers(config, vault, (line) => logs.push(line))
  const files = () =>
    readdirSync(root)
      .map((name) => readFileSync(path.join(root, name), 'utf8'))
      .join('\n')
  const save = (change: Partial<SharedMcpServer> = {}, key?: McpKey) =>
    shared.save({ ...GITHUB, ...change }, key, keepsKeys)
  return { shared, config, keys, vault, steps, saved, logs, files, save }
}

describe('a server for every project', () => {
  it('goes to the agents and accounts it names, and to no other', () => {
    const { shared, save } = setup()
    save({ for: [{ provider: 'claude-code' }, { provider: 'codex', accountId: 'work' }] })
    save({ id: 'syntax-notion', for: [{ provider: 'codex', accountId: 'default' }] })
    const ids = (provider: ProviderId, accountId?: string) =>
      shared.launch(provider, accountId).servers.map(({ id }) => id)
    expect(ids('claude-code')).toEqual(['syntax-github'])
    expect(ids('claude-code', 'work')).toEqual(['syntax-github'])
    expect(ids('codex', 'work')).toEqual(['syntax-github'])
    // No account named by the chat is the agent's own folder.
    expect(ids('codex')).toEqual(['syntax-notion'])
    expect(ids('codex', 'default')).toEqual(['syntax-notion'])
    expect(ids('opencode')).toEqual([])
  })

  it('adds those it names to those who have it, and tells whose chats change', () => {
    const { shared, save } = setup()
    const claude = { provider: 'claude-code' } as const
    const codex = { provider: 'codex' } as const
    expect(save()).toEqual([claude])
    // The same server for one more agent is no change for the one that has it.
    expect(save({ for: [codex] })).toEqual([codex])
    expect(shared.get('syntax-github')?.for).toEqual([claude, codex])
    expect(save({ for: [], displayName: 'Renamed' })).toEqual([])
    expect(save({ for: [], enabled: false })).toEqual([claude, codex])
    expect(shared.launch('codex', undefined).servers).toEqual([])
    expect(shared.of('codex', undefined)).toHaveLength(1)
    expect(save({ for: [], enabled: false, displayName: 'Off' })).toEqual([])
    expect(save({ for: [] })).toEqual([claude, codex])
    expect(shared.remove('syntax-github')).toEqual([claude, codex])
    expect(shared.remove('syntax-github')).toEqual([])
  })

  it('hands a sign-in that ended well to that account only', () => {
    const { shared, save } = setup()
    save({ id: 'syntax-notion', for: [] })
    const notion = shared.get('syntax-notion')!
    expect(shared.launch('claude-code', undefined).servers).toEqual([])
    const audience = { provider: 'claude-code', accountId: 'work' } as const
    expect(shared.admit(notion, audience)).toBe(true)
    expect(shared.admit(notion, audience)).toBe(true)
    expect(shared.get('syntax-notion')?.for).toEqual([audience])
    expect(shared.launch('claude-code', 'work').servers).toHaveLength(1)
    expect(shared.launch('claude-code', undefined).servers).toEqual([])
  })

  it('hands nobody a server that changed or went while they signed in', () => {
    const { shared, save } = setup()
    save({ for: [] })
    const before = shared.get('syntax-github')!
    save({ for: [], transport: { type: 'http', url: 'https://other.example.test/mcp' } })
    expect(shared.admit(before, { provider: 'codex' })).toBe(false)
    expect(shared.get('syntax-github')?.for).toEqual([])
    shared.remove('syntax-github')
    expect(shared.admit(before, { provider: 'codex' })).toBe(false)
    expect(shared.get('syntax-github')).toBeUndefined()
  })

  it('leaves one it cannot read in the file, unused', () => {
    const { shared, config, save } = setup()
    const newer = { id: 'syntax-later', runs: 'something else' }
    config.setShared('syntax-later', newer)
    save()
    expect(shared.launch('claude-code', undefined).servers).toHaveLength(1)
    expect(config.shared()['syntax-later']).toEqual(newer)
  })
})

describe('its key', () => {
  it('is in the key store alone', () => {
    const { shared, keys, files, save, logs } = setup()
    save({}, KEY)
    const [reference] = [...keys.keys()]
    expect(reference).toMatch(/^mcp\.shared\.[0-9a-f-]{36}$/)
    expect(keys.get(reference!)).toBe(KEY.value)
    expect(files()).toContain(reference)
    expect(files()).not.toContain(SECRET)
    const launch = shared.launch('claude-code', undefined)
    expect(launch.credentials).toEqual({ [reference!]: KEY.value })
    expect(JSON.stringify(launch.servers)).not.toContain(SECRET)
    expect(JSON.stringify(shared.get('syntax-github'))).not.toContain(SECRET)
    expect(logs).toEqual([])
  })

  it('is written before the server and the old one deleted after it', () => {
    const { shared, keys, steps, save } = setup()
    save({}, KEY)
    expect(steps).toEqual(['write', 'save'])
    steps.length = 0
    save({}, { ...KEY, value: 'Bearer another-key-0123456789' })
    expect(steps).toEqual(['write', 'save', 'erase'])
    expect([...keys.values()]).toEqual(['Bearer another-key-0123456789'])
    steps.length = 0
    shared.remove('syntax-github')
    expect(steps).toEqual(['erase', 'save'])
    expect(keys.size).toBe(0)
  })

  it('goes again when the server could not be saved, and the old one stays', () => {
    const { shared, keys, saved, save } = setup()
    save({}, KEY)
    saved.mockImplementationOnce(() => {
      throw new Error('the disk is full')
    })
    expect(() => save({}, { ...KEY, value: 'Bearer another-key-0123456789' })).toThrow('disk')
    expect([...keys.values()]).toEqual([KEY.value])
    expect(Object.values(shared.launch('claude-code', undefined).credentials)).toEqual([KEY.value])
  })

  it('stays when none is given, and the chats that have it notice nothing', () => {
    const { keys, save, shared } = setup()
    save({}, KEY)
    expect(save({ for: [{ provider: 'codex' }] })).toEqual([{ provider: 'codex' }])
    expect(Object.values(shared.launch('codex', undefined).credentials)).toEqual([KEY.value])
    save({ enabled: false })
    save({ enabled: true })
    expect(keys.size).toBe(1)
  })

  it('is never sent to an address it was not given for', () => {
    const { shared, keys, save } = setup()
    save({}, KEY)
    const transport = { type: 'http', url: 'https://other.example.test/mcp' } as const
    expect(() => save({ transport })).toThrow('needs its key again')
    expect(() => save({ transport: { type: 'stdio', command: 'npx' } })).toThrow('with an address')
    expect(shared.get('syntax-github')?.transport).toMatchObject(GITHUB.transport)
    save({ transport }, { ...KEY, value: 'Bearer another-key-0123456789' })
    expect([...keys.values()]).toEqual(['Bearer another-key-0123456789'])
  })

  it('is refused for an agent that is not known to keep it, whoever asks', () => {
    const { shared, keys, save } = setup()
    const openCode = [{ provider: 'opencode' }] as const
    const refusal = 'OpenCode is not known to keep a key'
    expect(() => save({ for: [...openCode] }, KEY)).toThrow(refusal)
    expect(keys.size).toBe(0)
    save({}, KEY)
    // To a key that is there already.
    expect(() => save({ for: [...openCode] })).toThrow(refusal)
    expect(shared.launch('opencode', undefined).servers).toEqual([])
    // And to one who has the server without a key.
    save({ id: 'syntax-docs', for: [...openCode] })
    expect(() => save({ id: 'syntax-docs', for: [] }, KEY)).toThrow(refusal)
  })

  it('is refused where it could be read or is none, without a word of it', () => {
    const { keys, files, save } = setup()
    const http = (url: string) => ({ transport: { type: 'http' as const, url } })
    const cases: Array<[Partial<SharedMcpServer>, string]> = [
      [http('http://api.example.test/mcp'), KEY.value],
      [http(`https://api.example.test/${SECRET}/mcp`), KEY.value],
      [http(`https://api.example.test/mcp?key=%65${SECRET.slice(1)}`), KEY.value],
      [{ displayName: SECRET }, KEY.value],
      [{ transport: { type: 'stdio', command: 'npx' } }, KEY.value],
      [{}, `Bearer ${SECRET}\r\nX-Other: 1`],
      [{}, `Bearer ${SECRET}\u00e4`],
      [{}, `${SECRET} `],
      [{}, 'Bearer '],
      [{}, 'Bearer short'],
    ]
    for (const [change, value] of cases) {
      let said = 'nothing'
      try {
        save(change, { ...KEY, value })
      } catch (error) {
        said = String(error)
      }
      expect(said, JSON.stringify(change)).not.toBe('nothing')
      expect(said).not.toContain(SECRET)
    }
    expect(keys.size).toBe(0)
    expect(files()).toBe('')
    expect(() => save(http('https://me:pass@api.example.test/mcp'))).toThrow('password')
    // This computer's own server needs no https.
    save(http('http://127.0.0.1:4000/mcp'), KEY)
    expect(keys.size).toBe(1)
  })

  it('that is gone leaves out its server alone', () => {
    const { shared, keys, save } = setup()
    save({}, KEY)
    save({ id: 'syntax-docs', displayName: 'Docs' })
    expect(shared.lacksKey(shared.get('syntax-github')!)).toBe(false)
    keys.clear()
    const launch = shared.launch('claude-code', undefined)
    expect(launch.servers.map(({ id }) => id)).toEqual(['syntax-docs'])
    expect(launch).toMatchObject({ credentials: {}, withoutKey: ['GitHub'] })
    expect(shared.lacksKey(shared.get('syntax-github')!)).toBe(true)
    expect(shared.lacksKey(shared.get('syntax-docs')!)).toBe(false)
    // It can still be taken away, or given a key again.
    save({}, KEY)
    expect(shared.launch('claude-code', undefined).withoutKey).toEqual([])
  })

  it('says so when the key store does not take or delete it', () => {
    const { shared, vault, save, logs } = setup()
    vault.write.mockImplementationOnce((_reference, value) => {
      throw new Error(`could not keep ${value}`)
    })
    expect(() => save({}, KEY)).toThrow(
      "This computer's key store did not take the key. Nothing was saved.",
    )
    expect(shared.get('syntax-github')).toBeUndefined()
    save({}, KEY)
    vault.erase.mockImplementationOnce(() => {
      throw new Error('locked')
    })
    expect(() => shared.remove('syntax-github')).toThrow('the connection is still there')
    expect(shared.get('syntax-github')).toBeDefined()
    // A replaced key that stays behind is no failure of the new one; the log names only its place.
    vault.erase.mockImplementationOnce(() => {
      throw new Error('locked')
    })
    save({}, { ...KEY, value: 'Bearer another-key-0123456789' })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/mcp\.shared\./)
    expect(logs[0]).not.toContain(SECRET)
  })
})

describe('a server of one project', () => {
  it('may have neither the id nor the key of one for every project', () => {
    expect(() => assertNotShared({ id: 'syntax-github' })).toThrow('there for every project')
    expect(() =>
      assertNotShared({
        id: 'mine',
        transport: {
          type: 'stdio',
          command: 'npx',
          environment: { KEY: { source: 'credential', credentialRef: 'mcp.shared.1' } },
        },
      }),
    ).toThrow('belongs to another connection')
    expect(() => assertNotShared({ id: 'github' })).not.toThrow()
  })
})
