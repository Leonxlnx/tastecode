/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'vitest'

test.runIf(process.platform === 'darwin')(
  'Swift draft migration, failed writes and image eviction',
  () => {
    const root = mkdtempSync(path.join(tmpdir(), 'syntax-drafts-'))
    try {
      const binary = path.join(root, 'checks')
      const ios = path.resolve('modules', 'tastecode-ui', 'ios')
      execFileSync('xcrun', [
        'swiftc',
        path.join(ios, 'Drafts.swift'),
        path.join(ios, 'AppModel.swift'),
        path.resolve('targets', 'DraftChecks.swift'),
        '-o',
        binary,
      ])
      execFileSync(binary, [])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  30000,
)
