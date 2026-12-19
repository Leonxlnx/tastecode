import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ProviderLimitSource } from '@harness/contracts'
import { AgentToolsEndpoint } from './agent-tools-mcp.js'
import { LimitResetError, LimitResets, limitWindowFull } from './limit-reset.js'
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
      expect(cwd).toBe(path.join(root, 'limit-reset'))
      expect(readdirSync(cwd)).toEqual([])
    } finally {
      run.mockRestore()
      await orchestrator.disposeAll()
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
