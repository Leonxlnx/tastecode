import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ProviderLimitSource } from '@harness/contracts'
import { AgentToolsEndpoint } from './agent-tools-mcp.js'
import {
  LimitResetError,
  LimitResets,
  limitWindowFull,
  openInFreshFolder,
  removeResetFolder,
  startIfEmpty,
  sweepResetFolders,
} from './limit-reset.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { limitResetCommandFor } from './providers.js'
import { Store } from './store.js'
import { TerminalManager } from './terminal.js'

const NOW = 1_800_000_000_000
const ready = (
  limits: Array<Partial<{ usedPercent: number; resetsAt: number; action: 'consume-reset' }>>,
) =>
  ({
    provider: 'claude-code',
    status: 'ready',
    limits: limits.map((limit, index) => ({ label: `w${index}`, usedPercent: 0, ...limit })),
  }) as ProviderLimitSource

describe('a limit reset is offered', () => {
  it('only while a window of the account is full and its reset is still ahead', () => {
    expect(limitWindowFull(undefined, NOW)).toBe(false)
    expect(limitWindowFull(ready([{ usedPercent: 99 }]), NOW)).toBe(false)
    expect(limitWindowFull(ready([{ usedPercent: 100, resetsAt: NOW + 60_000 }]), NOW)).toBe(true)
    expect(limitWindowFull(ready([{ usedPercent: 100 }]), NOW)).toBe(true)
    // Its reset time has passed: the window is free again, whatever the last reading said.
    expect(limitWindowFull(ready([{ usedPercent: 100, resetsAt: NOW - 1 }]), NOW)).toBe(false)
    // A row of spendable resets is not a full window.
    expect(limitWindowFull(ready([{ usedPercent: 100, action: 'consume-reset' }]), NOW)).toBe(false)
    expect(
      limitWindowFull(
        {
          provider: 'claude-code',
          status: 'unavailable',
          reason: 'unsupported',
        } as ProviderLimitSource,
        NOW,
      ),
    ).toBe(false)
  })

  it('opens the dialog the adapter declares, and none for an engine without one', () => {
    expect(limitResetCommandFor('claude-code')).toMatch(/^claude \/limit-reset$/)
    expect(() => limitResetCommandFor('codex')).toThrow(/no limit reset of its own/)
    expect(() => limitResetCommandFor('grok')).toThrow(/no limit reset of its own/)
  })
})

describe('reset terminals', () => {
  it('allow one per account at a time, and read the limits again when it closes', () => {
    const resets = new LimitResets()
    const closed = vi.fn()
    let n = 0
    const start = () => `t${++n}`
    expect(resets.open('claude-code@default', start, closed)).toBe('t1')
    expect(() => resets.open('claude-code@default', start, closed)).toThrow(LimitResetError)
    // Another account is its own.
    expect(resets.open('claude-code@acc-2', start, vi.fn())).toBe('t2')
    resets.exited('t-other')
    expect(closed).not.toHaveBeenCalled()
    resets.exited('t1')
    expect(closed).toHaveBeenCalledTimes(1)
    expect(resets.isOpen('claude-code@default')).toBe(false)
    expect(resets.open('claude-code@default', start, closed)).toBe('t3')
  })

  it("start in an empty folder of the app's own, never the home folder", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-'))
    const run = vi.spyOn(TerminalManager.prototype, 'run').mockReturnValue('reset-term')
    const orchestrator = new Orchestrator(new Store(':memory:'), {
      onEvent: () => {},
      onLog: () => {},
      onLogin: () => {},
      mcpConfig: new McpConfigStore(path.join(root, 'mcp.json')),
      worktreeRoot: path.join(root, 'trees'),
      limitResetRoot: root,
    })
    try {
      const environment = { CLAUDE_CONFIG_DIR: path.join(root, 'account') }
      expect(
        orchestrator.launchLimitReset(
          'claude-code@acc-2',
          'claude /limit-reset',
          100,
          30,
          environment,
          () => {},
        ),
      ).toBe('reset-term')
      expect(run).toHaveBeenCalledTimes(1)
      const [key, command, cwd, columns, rows, env] = run.mock.calls[0]!
      expect([key, command, columns, rows, env]).toEqual([
        'reset:claude-code@acc-2',
        'claude /limit-reset',
        100,
        30,
        environment,
      ])
      // Claude Code trusts a home folder for one session only, so it asked on every reset there.
      expect(cwd).not.toBe(os.homedir())
      expect(path.dirname(cwd)).toBe(path.join(root, 'limit-reset'))
      expect(readdirSync(cwd)).toEqual([])
      // Another account's reset gets a folder of its own.
      orchestrator.launchLimitReset(
        'claude-code@acc-3',
        'claude /limit-reset',
        100,
        30,
        {},
        () => {},
      )
      expect(run.mock.calls[1]![2]).not.toBe(cwd)
    } finally {
      run.mockRestore()
      await orchestrator.disposeAll()
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
    }
  })

  it('make a new, empty folder for every reset and remove it once its terminal closed', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-'))
    try {
      const resets = new LimitResets()
      const seen: string[] = []
      const closed = vi.fn()
      const start = (folder: string) => {
        expect(readdirSync(folder)).toEqual([])
        seen.push(folder)
        return `t${seen.length}`
      }
      expect(openInFreshFolder(resets, 'claude-code@default', root, start, closed)).toBe('t1')
      // The agent writes into it while it runs; the folder goes with the terminal.
      writeFileSync(path.join(seen[0]!, 'left-behind.txt'), 'x')
      resets.exited('t1')
      expect(closed).toHaveBeenCalledTimes(1)
      expect(existsSync(seen[0]!)).toBe(false)
      expect(openInFreshFolder(resets, 'claude-code@default', root, start, closed)).toBe('t2')
      expect(seen[1]).not.toBe(seen[0])
      // Refused while one is open: no folder is left behind for it.
      expect(() => openInFreshFolder(resets, 'claude-code@default', root, start, closed)).toThrow(
        LimitResetError,
      )
      expect(readdirSync(path.join(root, 'limit-reset'))).toEqual([path.basename(seen[1]!)])
      resets.exited('t2')
      expect(readdirSync(path.join(root, 'limit-reset'))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
    }
  })

  it('sweeps only its own left-over folders, never one still open, a file or a link', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-'))
    const outside = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-outside-'))
    try {
      const parent = path.join(root, 'limit-reset')
      mkdirSync(parent)
      writeFileSync(path.join(outside, 'keep.txt'), 'x')
      // An old reset folder holding a junction (a directory link off Windows) to elsewhere.
      mkdirSync(path.join(parent, 'reset-abc123'))
      writeFileSync(path.join(parent, 'reset-abc123', 'session.json'), '{}')
      symlinkSync(outside, path.join(parent, 'reset-abc123', 'link'), 'junction')
      // Ours by name, but a link itself: left alone, its target untouched.
      symlinkSync(outside, path.join(parent, 'reset-lnk456'), 'junction')
      // A reset that is still open.
      mkdirSync(path.join(parent, 'reset-open78'))
      // Not ours: other names, and a file named like ours.
      mkdirSync(path.join(parent, 'notes'))
      mkdirSync(path.join(parent, 'reset-toolong1'))
      writeFileSync(path.join(parent, 'reset-file99'), 'x')

      const keep = new Set([path.join(parent, 'reset-open78')])
      expect(sweepResetFolders(root, keep)).toBe(1)
      expect(readdirSync(parent).sort()).toEqual([
        'notes',
        'reset-file99',
        'reset-lnk456',
        'reset-open78',
        'reset-toolong1',
      ])
      expect(readdirSync(outside)).toEqual(['keep.txt'])
      // No folder at all: nothing to do, nothing thrown.
      expect(sweepResetFolders(path.join(root, 'missing'))).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
      rmSync(outside, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
    }
  })

  it('sweeps left-overs of earlier resets when the next one opens', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-'))
    try {
      mkdirSync(path.join(root, 'limit-reset', 'reset-old123'), { recursive: true })
      const resets = new LimitResets()
      openInFreshFolder(
        resets,
        'claude-code@default',
        root,
        () => 't1',
        () => {},
      )
      expect(readdirSync(path.join(root, 'limit-reset'))).not.toContain('reset-old123')
      expect(readdirSync(path.join(root, 'limit-reset'))).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
    }
  })

  it('never follows a junction put in place of its limit-reset folder, at a reset or at start', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-'))
    const target = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-target-'))
    const run = vi.spyOn(TerminalManager.prototype, 'run').mockReturnValue('reset-term')
    const orchestrator = new Orchestrator(new Store(':memory:'), {
      onEvent: () => {},
      onLog: () => {},
      onLogin: () => {},
      mcpConfig: new McpConfigStore(path.join(root, 'mcp.json')),
      worktreeRoot: path.join(root, 'trees'),
      limitResetRoot: root,
    })
    try {
      // Someone else's folders that happen to carry our names, in the junction's target.
      mkdirSync(path.join(target, 'reset-abc123'))
      writeFileSync(path.join(target, 'reset-abc123', 'theirs.txt'), 'x')
      mkdirSync(path.join(target, 'reset-def456'))
      symlinkSync(target, path.join(root, 'limit-reset'), 'junction')
      const before = readdirSync(target).sort()

      // The sweep at start.
      const log: string[] = []
      expect(sweepResetFolders(root, new Set(), { log: (line) => log.push(line) })).toBe(0)
      expect(log.join('\n')).toMatch(/not a plain folder/)
      expect(orchestrator.sweepLimitResetFolders()).toBe(0)
      expect(readdirSync(target).sort()).toEqual(before)

      // The sweep at a reset: nothing swept, and no reset opened through the junction.
      const start = vi.fn(() => 't1')
      expect(() =>
        openInFreshFolder(new LimitResets(), 'claude-code@default', root, start, () => {}),
      ).toThrow(LimitResetError)
      expect(() =>
        orchestrator.launchLimitReset(
          'claude-code@acc-2',
          'claude /limit-reset',
          100,
          30,
          {},
          () => {},
        ),
      ).toThrow(LimitResetError)
      expect(start).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
      expect(readdirSync(target).sort()).toEqual(before)
      expect(readdirSync(path.join(target, 'reset-abc123'))).toEqual(['theirs.txt'])
    } finally {
      run.mockRestore()
      await orchestrator.disposeAll()
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
      rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
    }
  })

  it('sweeps nothing when its limit-reset folder is a file', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-'))
    try {
      writeFileSync(path.join(root, 'limit-reset'), 'x')
      expect(sweepResetFolders(root)).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
    }
  })

  it('never throws when a folder cannot be removed, and tries again later', () => {
    const later: Array<{ run: () => void; ms: number }> = []
    const log = vi.fn()
    const remove = vi.fn((_folder: string) => {
      throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' })
    })
    const removal = { remove, log, later: (run: () => void, ms: number) => later.push({ run, ms }) }
    expect(removeResetFolder('X:\\nowhere\\reset-abc123', removal)).toBe(false)
    expect(log.mock.calls[0]![0]).toContain('EBUSY')
    expect(later.map(({ ms }) => ms)).toEqual([2_000])
    later.shift()!.run()
    later.shift()!.run()
    later.shift()!.run()
    // Three spaced tries, then it is left to the next sweep.
    expect(remove).toHaveBeenCalledTimes(4)
    expect(later).toEqual([])
    expect(log.mock.calls.at(-1)![0]).toContain('the next sweep tries again')
  })

  it('never starts a terminal in a folder that is not empty', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'harness-limit-reset-'))
    try {
      writeFileSync(path.join(root, '.claude.json'), '{}')
      const start = vi.fn(() => 't1')
      expect(() => startIfEmpty(root, start)).toThrow(/not empty/)
      expect(start).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
    }
  })

  it('never starts a terminal when the account already has one open', () => {
    const resets = new LimitResets()
    const start = vi.fn(() => 't1')
    resets.open('k', start, () => {})
    expect(() => resets.open('k', start, () => {})).toThrow()
    expect(start).toHaveBeenCalledTimes(1)
  })
})

describe('no agent can reach a reset', () => {
  it('is offered no tool that opens or spends one', async () => {
    const endpoint = new AgentToolsEndpoint(
      {
        listModels: async () => ({}),
        start: async () => ({}),
        wait: async () => ({}),
        stop: async () => ({}),
        usageLimits: async () => ({}),
      },
      { run: async () => ({ ok: true }) as never },
      { offered: () => true, run: async () => ({}) as never },
    )
    try {
      const url = await endpoint.url()
      const grant = endpoint.grant()
      grant.bind('chat-1')
      const body = await new Promise<string>((resolve, reject) => {
        const outgoing = httpRequest(
          url,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: grant.authorization },
          },
          (response) => {
            const chunks: Buffer[] = []
            response.on('data', (chunk: Buffer) => chunks.push(chunk))
            response.on('end', () => resolve(Buffer.concat(chunks).toString()))
          },
        )
        outgoing.on('error', reject)
        outgoing.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
      })
      const names = (JSON.parse(body).result.tools as Array<{ name: string }>).map((t) => t.name)
      expect(names.length).toBeGreaterThan(0)
      expect(names.filter((name) => /reset/i.test(name))).toEqual([])
    } finally {
      await endpoint.close()
    }
  })
})
