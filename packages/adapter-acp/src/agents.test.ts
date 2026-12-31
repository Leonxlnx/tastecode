import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acpAccount, acpSignOut } from './account.js'
import { AcpAdapter, parseAcpThreadId } from './adapter.js'
import {
  ACP_AGENTS,
  LISTED_AGENTS,
  acpCanSignOut,
  detectAgents,
  findAgentSpec,
  listedAgents,
  parseKimiModels,
} from './agents.js'

describe('ACP persisted sessions', () => {
  it('keeps provider-native session ids intact', () => {
    expect(parseAcpThreadId('acp-kimi-session_abc-123', 'kimi')).toBe('session_abc-123')
    expect(() => parseAcpThreadId('acp-gemini-session_abc', 'kimi')).toThrow('does not belong')
  })

  it('records the Kimi wire version verified by the real binary', () => {
    expect(findAgentSpec('kimi')).toMatchObject({
      command: 'kimi',
      args: ['acp'],
      verified: true,
      supportedVersion: '0.29',
    })
  })

  it('lists Gemini CLI and Qwen Code again, and says what Gemini still takes', () => {
    expect(findAgentSpec('gemini')).toMatchObject({ command: 'gemini', args: ['--acp'] })
    expect(findAgentSpec('gemini')?.problem).toContain('paid API key')
    expect(findAgentSpec('qwen')).toMatchObject({ command: 'qwen', args: ['--acp'] })
    const ids = LISTED_AGENTS.map((agent) => agent.id)
    expect(ids).toEqual(expect.arrayContaining(['gemini', 'qwen']))
  })

  it('lists an agent only on the systems its maker has it for, and still finds it elsewhere', () => {
    const on = (platform: NodeJS.Platform) => listedAgents(platform).map((agent) => agent.id)
    expect(on('darwin')).toContain('openhands')
    expect(on('linux')).toContain('openhands')
    expect(on('win32')).not.toContain('openhands')
    // A chat from another computer names it all the same.
    expect(findAgentSpec('openhands')?.command).toBe('openhands')
  })

  it('reports Kimi signed in only once the login left its credential file', async () => {
    const home = mkdtempSync(join(tmpdir(), 'acp-home-'))
    try {
      expect(await acpAccount('kimi', home, {})).toEqual({ signedIn: false })
      mkdirSync(join(home, '.kimi-code', 'credentials'), { recursive: true })
      writeFileSync(join(home, '.kimi-code', 'credentials', 'kimi-code.json'), '{}')
      expect(await acpAccount('kimi', home)).toEqual({ signedIn: true })
      // No check declared for Qwen: state is unknown, reported signed-out so
      // the sign-in flow stays reachable.
      expect(await acpAccount('qwen', home)).toEqual({ signedIn: false })
      // Sign-out deletes exactly the file the login left, and nothing else.
      await acpSignOut('kimi', home)
      expect(await acpAccount('kimi', home)).toEqual({ signedIn: false })
      await expect(acpSignOut('qwen', home)).rejects.toThrow('does not support')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  describe('Kimi sign-in follows the file its model provider reads', () => {
    // A login from outside China (kimi-code 0.29.1) writes these endpoints and
    // keeps its token in the slot named by their hash, not in kimi-code.json.
    const INTERNATIONAL = [
      '[providers."managed:kimi-code"]',
      'type = "kimi"',
      'api_key = ""',
      'base_url = "https://api.kimi.ai/coding/v1"',
      '',
      '[providers."managed:kimi-code".oauth]',
      'storage = "file"',
      'key = "oauth/kimi-code-env-0e4f99c69cc27850"',
      'oauth_host = "https://auth.kimi.ai"',
      '',
    ].join('\n')
    const SCOPED = 'kimi-code-env-0e4f99c69cc27850.json'
    let home = ''
    const kimi = (...parts: string[]) => join(home, '.kimi-code', ...parts)
    const login = (name: string, root = kimi()) => {
      mkdirSync(join(root, 'credentials'), { recursive: true })
      writeFileSync(join(root, 'credentials', name), '{}')
    }
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'acp-kimi-'))
    })
    afterEach(() => rmSync(home, { recursive: true, force: true }))

    it('is signed out with only a kimi-code.json the provider never reads', async () => {
      mkdirSync(kimi(), { recursive: true })
      writeFileSync(kimi('config.toml'), INTERNATIONAL)
      login('kimi-code.json')
      expect(await acpAccount('kimi', home, {})).toEqual({ signedIn: false })
      login(SCOPED)
      expect(await acpAccount('kimi', home, {})).toEqual({ signedIn: true })
      // Sign-out removes the file the provider reads, so the state turns honest.
      await acpSignOut('kimi', home, {})
      expect(existsSync(kimi('credentials', SCOPED))).toBe(false)
      expect(await acpAccount('kimi', home, {})).toEqual({ signedIn: false })
    })

    it('reads the inline oauth table and literal strings too', async () => {
      mkdirSync(kimi(), { recursive: true })
      writeFileSync(
        kimi('config.toml'),
        [
          "[ providers . 'managed:kimi-code' ]",
          "base_url = 'https://api.kimi.ai/coding/v1/' # trailing slash is ignored",
          'oauth = { storage = "file", key = "x", oauth_host = "https://auth.kimi.ai" }',
        ].join('\n'),
      )
      login(SCOPED)
      expect(await acpAccount('kimi', home, {})).toEqual({ signedIn: true })
    })

    it('uses kimi-code.json for the default endpoints and without a config', async () => {
      login('kimi-code.json')
      expect(await acpAccount('kimi', home, {})).toEqual({ signedIn: true })
      writeFileSync(
        kimi('config.toml'),
        '[providers."managed:kimi-code"]\nbase_url = "https://api.kimi.com/coding/v1"\n',
      )
      expect(await acpAccount('kimi', home, {})).toEqual({ signedIn: true })
    })

    it('follows KIMI_CODE_HOME and the endpoint variables the CLI reads', async () => {
      const elsewhere = join(home, 'elsewhere')
      login('kimi-code.json', elsewhere)
      expect(await acpAccount('kimi', home, { KIMI_CODE_HOME: elsewhere })).toEqual({
        signedIn: true,
      })
      // An endpoint variable overrides the configured pair, as on a turn.
      expect(
        await acpAccount('kimi', home, {
          KIMI_CODE_HOME: elsewhere,
          KIMI_CODE_BASE_URL: 'https://api.kimi.ai/coding/v1',
          KIMI_CODE_OAUTH_HOST: 'https://auth.kimi.ai',
        }),
      ).toEqual({ signedIn: false })
      login(SCOPED, elsewhere)
      expect(
        await acpAccount('kimi', home, {
          KIMI_CODE_HOME: elsewhere,
          KIMI_CODE_BASE_URL: 'https://api.kimi.ai/coding/v1',
          KIMI_CODE_OAUTH_HOST: 'https://auth.kimi.ai',
        }),
      ).toEqual({ signedIn: true })
    })
  })

  it('offers sign-out only where a command or credential file can do it', () => {
    expect(acpCanSignOut(findAgentSpec('kimi')!)).toBe(true)
    expect(acpCanSignOut(findAgentSpec('devin')!)).toBe(true)
    expect(acpCanSignOut(findAgentSpec('droid')!)).toBe(false)
  })
})

describe('ACP agent library', () => {
  it('lists each library agent once, with its maker and a way to set it up', () => {
    const ids = LISTED_AGENTS.map((agent) => agent.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const agent of LISTED_AGENTS) {
      expect(agent.maker, agent.id).toBeTruthy()
      expect(agent.setup.installUrl, agent.id).toMatch(/^https:\/\//)
      expect(agent.setup.login, agent.id).toBe('provider')
    }
  })

  it('keeps every thread id prefix unambiguous', () => {
    // `acp-<id>-<session>` names a chat's agent, and `acp-grok-` is Grok's own.
    const ids = [...ACP_AGENTS.map((agent) => agent.id), 'grok']
    for (const id of ids) {
      for (const other of ids) {
        if (id !== other) expect(other.startsWith(`${id}-`), `${id} / ${other}`).toBe(false)
      }
    }
    expect(ids.filter((id) => id === 'grok')).toHaveLength(1)
  })

  it('does not repeat an agent that is already a provider of its own', () => {
    const providers = ['claude', 'codex', 'grok', 'cursor', 'opencode', 'antigravity', 'agy', 'pi']
    for (const agent of LISTED_AGENTS) {
      expect(providers, agent.id).not.toContain(agent.id)
      expect(providers, agent.id).not.toContain(agent.command)
    }
  })

  it('starts Muse Code and VT Code with the settings that turn their ACP on', () => {
    expect(findAgentSpec('muse')?.env).toEqual({ MUSE_EXPERIMENTAL_ACP: 'on' })
    // VT Code trusts every folder by itself unless it is told to ask.
    expect(findAgentSpec('vtcode')?.env).toMatchObject({
      VT_ACP_ENABLED: '1',
      VT_ACP_ZED_WORKSPACE_TRUST: 'tools_policy',
    })
  })

  it('never starts an agent by a name another program has on Windows', () => {
    // Command Code's short name is `cmd`.
    for (const agent of ACP_AGENTS) expect(agent.command, agent.id).not.toMatch(/^(cmd|agent)$/)
  })

  it('gives one that takes over another program, or takes more than a command, its guide', () => {
    for (const id of ['autohand', 'amp', 'hermes', 'fast-agent', 'deepagents'])
      expect(findAgentSpec(id)?.setup.installCommand, id).toBeUndefined()
  })

  it('says what an npm install lacks, and nothing of one that is here or brings its own', async () => {
    const found = async (here: string[]) =>
      new Map(
        (await detectAgents(async (command) => here.includes(command))).map((agent) => [
          agent.id,
          agent,
        ]),
      )
    const without = await found(['copilot'])
    expect(without.get('cline')).toMatchObject({
      installed: false,
      setup: { installNeeds: 'Node.js' },
    })
    expect(without.get('copilot')?.installed).toBe(true)
    expect(without.get('copilot')?.setup.installNeeds).toBeUndefined()
    expect(without.get('devin')?.setup.installNeeds).toBeUndefined()
    expect((await found(['npm'])).get('cline')?.setup.installNeeds).toBeUndefined()
  })

  it('checks a sign-in for every listed agent, so none shows a sign-in it cannot know', () => {
    for (const agent of LISTED_AGENTS) {
      expect(
        Boolean(agent.authStatus ?? agent.credentialProbe ?? agent.sessionModels),
        agent.id,
      ).toBe(true)
    }
  })

  it('installs from the vendor script on each platform it publishes one for', () => {
    const command = findAgentSpec('devin')!.setup.installCommand ?? ''
    // Devin publishes a PowerShell setup for Windows, which runs as an encoded
    // command, and a script for bash elsewhere.
    const script = command.startsWith('powershell.exe')
      ? Buffer.from(command.slice(command.lastIndexOf(' ') + 1), 'base64').toString('utf16le')
      : command
    expect(script).toContain(
      process.platform === 'win32' ? 'https://static.devin.ai/cli/setup.ps1' : 'bash',
    )
    expect(findAgentSpec('copilot')!.setup.installCommand).toBe('npm install -g @github/copilot')
  })
})

describe('ACP model discovery', () => {
  it('normalizes the models reported by Kimi itself', () => {
    expect(
      parseKimiModels(
        JSON.stringify({
          models: {
            'kimi-code/k3': {
              displayName: 'Kimi K3',
              supportEfforts: ['low', 'high'],
              defaultEffort: 'high',
            },
          },
        }),
      ),
    ).toEqual([
      {
        id: 'kimi-code/k3',
        displayName: 'Kimi K3',
        isDefault: true,
        reasoningEfforts: ['low', 'high'],
        defaultReasoningEffort: 'high',
        serviceTiers: [],
        lab: 'Moonshot',
        family: 'kimi-k',
        generation: '3',
      },
    ])
  })

  it('declares one Kimi K line, so the newest K supersedes older variants', () => {
    // The catalog the Kimi CLI listed on 2026-10-18, in its own order.
    const models = parseKimiModels(
      JSON.stringify({
        models: {
          'kimi-code/kimi-for-coding': { displayName: 'K2.8 Preview' },
          'kimi-code/kimi-for-coding-highspeed': { displayName: 'K2.7 Code Highspeed' },
          'kimi-code/k3': { displayName: 'K3' },
          'kimi-code/k3-256k': { displayName: 'K3-256k' },
          'kimi-code/custom': {},
        },
      }),
    )
    expect(models.map(({ id, family, generation }) => ({ id, family, generation }))).toEqual([
      { id: 'kimi-code/kimi-for-coding', family: 'kimi-k', generation: '2.8' },
      { id: 'kimi-code/kimi-for-coding-highspeed', family: 'kimi-k', generation: '2.7' },
      { id: 'kimi-code/k3', family: 'kimi-k', generation: '3' },
      { id: 'kimi-code/k3-256k', family: 'kimi-k', generation: '3' },
      // A name without a K version declares no lineage.
      { id: 'kimi-code/custom', family: undefined, generation: undefined },
    ])
  })
})

describe('ACP registered launches', () => {
  it('constructs registered agents and rejects unknown ids', async () => {
    const adapter = new AcpAdapter('gemini')
    expect(adapter.capabilities.approvals).toBe(true)
    expect(() => new AcpAdapter('not-a-registered-agent')).toThrow('unknown ACP agent')
    await adapter.dispose()
  })
})
