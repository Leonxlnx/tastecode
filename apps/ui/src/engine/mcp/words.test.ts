import { describe, expect, it } from 'vitest'
import { addressIn, failedWords, idFor } from './words'

describe('the id a name becomes', () => {
  it('is the name where every agent takes it, else what is left of it', () => {
    expect(idFor('github')).toBe('github')
    expect(idFor(' My_Tools ')).toBe('My_Tools')
    expect(idFor('Google Drive')).toBe('google-drive')
    expect(idFor('Jira & Confluence (work)')).toBe('jira-confluence-work')
    expect(idFor('my.tools')).toBe('my-tools')
    expect(idFor('工具')).toBe('工具')
  })
})

describe('what was typed as an address', () => {
  it('is one with or without its beginning', () => {
    expect(addressIn(' https://mcp.linear.app/mcp ')).toBe('https://mcp.linear.app/mcp')
    expect(addressIn('mcp.linear.app/mcp')).toBe('https://mcp.linear.app/mcp')
    expect(addressIn('localhost:3000/mcp')).toBe('http://localhost:3000/mcp')
    expect(addressIn('127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
  })

  it('is not a command, a file or a package', () => {
    for (const command of [
      'npx @playwright/mcp@latest',
      'server.py',
      'github-mcp-server',
      'C:\\tools\\files-mcp.exe',
      './bin/server',
      'uvx mcp.server.fetch',
    ])
      expect(addressIn(command)).toBeUndefined()
  })
})

describe('why one didn’t start', () => {
  const run = { type: 'stdio' as const, command: 'npx', args: ['tool'] }
  const call = { type: 'http' as const, url: 'https://mcp.example.com/mcp' }
  it('says what it means, then what was reported', () => {
    expect(failedWords('spawn npx ENOENT', run, 'npx')).toBe(
      'The command npx isn’t on this computer. Install it, or remove the connection and add it with the command’s full path. It said: spawn npx ENOENT',
    )
    expect(failedWords('request timed out after 30s', call, 'mcp.example.com')).toMatch(
      /^mcp\.example\.com took too long to answer\./,
    )
    expect(failedWords('connect ECONNREFUSED 127.0.0.1:1', call, '127.0.0.1:1')).toMatch(
      /^127\.0\.0\.1:1 doesn’t answer\./,
    )
    expect(failedWords('MCP error -32000: Connection closed', run, 'npx')).toMatch(
      /^npx ended before it answered\./,
    )
  })

  it('leaves what it can’t read, and one whose way is not known, as it was reported', () => {
    expect(failedWords('It exited with code 1', undefined)).toBe('It exited with code 1')
    expect(failedWords('Missing API key', run, 'npx')).toBe('Missing API key')
  })
})
