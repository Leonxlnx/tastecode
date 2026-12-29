/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect } from 'vitest'

test.runIf(process.platform === 'darwin')(
  'ordinary words reach the intended Settings row',
  () => {
    const page = path.resolve('modules', 'tastecode-ui', 'ios', 'SettingsController.swift')
    const source = readFileSync(page, 'utf8')
    const entries = Array.from(
      source.matchAll(/\("(\w+)", "([^"]+)", "([^"]+)"\)/g),
      ([, id, label, words]) => [id, label, words],
    )
    const cases = {
      queue: 'send',
      bullets: 'format',
      alerts: 'needs',
      shortcuts: 'window',
      thinking: 'thinking',
      archive: 'archive',
      cookies: 'browser',
      'API key': 'newConnection',
      quota: 'display',
      tokens: 'period',
      webhook: 'add',
      snippets: 'add',
      reconnect: 'source',
      'skill.md': 'install',
      notes: 'reply',
      delegate: 'other',
      resume: 'restart',
      drafts: 'requests',
      'dark MODE': 'theme',
      'bold text': 'bold',
      mute: 'chats',
      approval: 'needs',
      'github login': 'account',
      wallpaper: 'wallpaper',
      licenses: 'version',
      pairing: 'add',
    }
    expect(entries.length).toBeGreaterThan(30)
    const root = mkdtempSync(path.join(tmpdir(), 'syntax-settings-'))
    try {
      const main = path.join(root, 'main.swift')
      const binary = path.join(root, 'settings')
      writeFileSync(
        main,
        [
          'let entries = ' + JSON.stringify(entries),
          'for pair in ' + JSON.stringify(Object.entries(cases)) + ' {',
          '  let query = SettingQuery(pair[0])',
          '  let matches = entries.compactMap { row in query.score(row[1], row[2]).map { ($0, row[0]) } }',
          '  if matches.sorted(by: { $0.0 < $1.0 }).first?.1 != pair[1] { print(pair[0]) }',
          '}',
        ].join('\n'),
      )
      execFileSync('xcrun', ['swiftc', page, main, '-o', binary])
      expect(execFileSync(binary, [], { encoding: 'utf8' })).toBe('')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  30000,
)
