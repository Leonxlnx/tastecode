import { describe, expect, it } from 'vitest'
import { claudeCliArgs } from './cli-runtime.js'

describe('claudeCliArgs', () => {
  it('turns off every built-in tool the way the SDK does for an empty list', () => {
    const args = claudeCliArgs({ tools: [], strictMcpConfig: true })
    expect(args).toContain('--tools=')
    expect(args).toContain('--strict-mcp-config')
  })

  it('names the tools of a list and the default set for the preset', () => {
    expect(claudeCliArgs({ tools: ['Read', 'Grep'] })).toContain('--tools=Read,Grep')
    expect(claudeCliArgs({ tools: { type: 'preset', preset: 'claude_code' } })).toContain(
      '--tools=default',
    )
  })

  it('adds no tools flag when the option is absent', () => {
    expect(claudeCliArgs({}).some((arg) => arg.startsWith('--tools'))).toBe(false)
  })
})
