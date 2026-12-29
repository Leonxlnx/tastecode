import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { stateOf } from '../../../ui/src/engine/git/write'
import { checkoutView } from './git'
import { relative } from './paths'
import { took } from './steps'

it('matches desktop Git status for tracked, new, and fork branches', () => {
  const base = {
    branch: 'topic',
    defaultBranch: 'main',
    available: true,
    repository: 'me/repo',
    fetchedAt: 1,
  }
  for (const upstream of ['origin/topic', 'upstream/main', 'user:topic', undefined]) {
    for (const ahead of [0, 2]) {
      const input = { ...base, upstream, ahead }
      const desktop = stateOf(input)
      const mobile = checkoutView(input)
      expect(mobile.push).toBe(!!desktop.push)
      expect(!!mobile.create).toBe(!!desktop.create)
      expect(mobile.create?.base).toBe(desktop.create?.base)
    }
  }
})

it.runIf(process.platform === 'darwin')(
  'recovers mixed rows once and shares path and clock examples with Swift',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'transcript-test-'))
    try {
      const app = join(import.meta.dirname, '../..')
      const binary = join(dir, 'test')
      execFileSync('xcrun', [
        'swiftc',
        join(app, 'modules/tastecode-ui/ios/ViewModels.swift'),
        join(app, 'tests/Transcript.swift'),
        '-o',
        binary,
      ])
      const paths = [
        ['C:\\Repo\\src\\lib', 'c:/repo/'],
        ['/private/var/demo/src', '/var/demo'],
        ['/tmp/a', '/private/tmp/a'],
        ['/x/other', '/x/repo'],
        ['/repo-more/src', '/repo'],
      ]
      const milliseconds = [1000, 1500, 59000, 60000, 63000, 3600000, 4000999]
      const patch = JSON.stringify({
        meta: {
          id: 't',
          title: 'test',
          pinned: false,
          archived: false,
          status: 'ready',
          running: false,
          waiting: false,
          hasOlder: false,
          loadingOlder: false,
          setup: { access: 'ask', accessTitle: 'Ask', images: true, switchable: true },
          queue: [],
          canSteer: false,
          plan: [],
        },
        rows: [
          { key: 'a', kind: 'assistant', text: 'one' },
          { key: 'bad', kind: 'steps', steps: [{ icon: 'future' }] },
          { key: 'b', kind: 'user', text: 'two' },
          null,
        ],
        order: ['a', 'bad', 'b', 'missing'],
        reset: true,
      })
      const actual = JSON.parse(
        execFileSync(binary, [], {
          input: JSON.stringify({ paths, milliseconds, patch }),
          encoding: 'utf8',
        }),
      )
      expect(actual).toEqual([
        milliseconds.map(took),
        paths.map(([path, root]) => {
          const value = relative(path!, root!)
          return value === '.' ? '' : value
        }),
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  20000,
)
