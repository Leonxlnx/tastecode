import { describe, expect, it, vi } from 'vitest'
import { removeCodexMcpServer, signOutCodexMcpServer } from './mcp-cli.js'

// Startup noise codex-cli 0.173 prints when CODEX_HOME sits in a temporary folder.
const WARNING =
  'WARNING: proceeding, even though we could not create PATH aliases: Refusing to create helper binaries'

describe('Codex MCP commands', () => {
  it('signs out with codex mcp logout', async () => {
    const run = vi.fn(async () => ({
      code: 0,
      stdout: "Removed OAuth credentials for 'docs'.\n",
      stderr: `${WARNING}\n`,
    }))
    await signOutCodexMcpServer('docs', { run })
    expect(run).toHaveBeenCalledWith('codex', ['mcp', 'logout', 'docs'], 30_000, {})
  })

  it("passes Codex's own reason for a refusal, without its warnings", async () => {
    const run = vi.fn(async () => ({
      code: 1,
      stdout: '',
      stderr: `${WARNING}\nError: No MCP server named 'nope' found in configuration.\n`,
    }))
    await expect(signOutCodexMcpServer('nope', { run })).rejects.toThrow(
      "No MCP server named 'nope' found in configuration.",
    )
  })

  it('removes with codex mcp remove, and counts a name it did not find as a failure', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: "Removed global MCP server 'docs'.\n" }))
    await removeCodexMcpServer('docs', { run, env: { CODEX_HOME: '/codex' } })
    expect(run).toHaveBeenCalledWith('codex', ['mcp', 'remove', 'docs'], 30_000, {
      env: { CODEX_HOME: '/codex' },
    })

    run.mockResolvedValueOnce({ code: 0, stdout: "No MCP server named 'project-docs' found.\n" })
    await expect(removeCodexMcpServer('project-docs', { run })).rejects.toThrow(
      "No MCP server named 'project-docs' found. Codex removes only servers in your own config.toml.",
    )
  })
})
