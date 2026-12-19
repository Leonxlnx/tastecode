import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Only the person changes how much a chat may do without asking. The one way in is the
 * `thread.setApproval` request of a client the server admitted (the desktop window with its
 * token, or a paired phone); no agent tool, MCP server, event or page has a path of its own.
 * This guard fails when new code in the server or in any package that runs beside it (the
 * adapters, the agent tools) names a mode setter or that request anywhere else, by any
 * receiver, optional call or bracket access, so that such a path is a decision someone makes
 * on purpose rather than an accident.
 */
const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..', '..')
const packages = path.join(repo, 'packages')
const ROOTS = [
  here,
  ...readdirSync(packages)
    // The shared contracts declare the request; they run nothing.
    .filter((name) => name !== 'contracts')
    .map((name) => path.join(packages, name, 'src'))
    .filter((dir) => existsSync(dir)),
]

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'fixtures' ? [] : sources(full)
    return /\.(ts|mts|mjs)$/.test(entry.name) && !/\.(test|bench)\.|test-support/.test(entry.name)
      ? [full]
      : []
  })
}

const FILES = ROOTS.flatMap(sources).map((file) => ({
  name: path.relative(repo, file).split(path.sep).join('/'),
  text: readFileSync(file, 'utf8'),
}))

const filesNaming = (pattern: RegExp) =>
  new Set(FILES.filter(({ text }) => pattern.test(text)).map(({ name }) => name))

const lines = (pattern: RegExp) =>
  FILES.flatMap(({ name, text }) =>
    text
      .split('\n')
      .filter((line) => pattern.test(line))
      .map(() => name),
  )

describe('who may change a chat’s access mode', () => {
  it('reads the server and the packages beside it', () => {
    expect(FILES.length).toBeGreaterThan(50)
    expect(FILES.some(({ name }) => name.startsWith('packages/adapter-claude-code/'))).toBe(true)
  })

  it('changes a live chat’s mode only from the thread.setApproval request', () => {
    expect(lines(/orchestrator\.setThreadApproval\(/)).toEqual(['apps/server/src/server.ts'])
    expect(filesNaming(/['"`]thread\.setApproval['"`]/)).toEqual(
      new Set(['apps/server/src/server.ts', 'apps/server/src/phone-access.ts']),
    )
  })

  it('names the mode setters only where a chat starts, moves, inherits, is imported or changes', () => {
    expect(filesNaming(/\bsetThreadApproval\b/)).toEqual(
      new Set([
        'apps/server/src/orchestrator.ts',
        'apps/server/src/provider-history.ts',
        'apps/server/src/server.ts',
        'apps/server/src/store.ts',
      ]),
    )
    // A session's setter: wired per adapter, called by the orchestrator's own change, and one
    // adapter that hands it to the ACP session it wraps.
    expect(filesNaming(/(\.|\?\.|\[['"`])setApproval\b/)).toEqual(
      new Set([
        'apps/server/src/adapters.ts',
        'apps/server/src/orchestrator.ts',
        'apps/server/src/phone-access.ts',
        'apps/server/src/server.ts',
        'packages/adapter-antigravity/src/adapter.ts',
      ]),
    )
    expect(new Set(lines(/session\.setApproval!?\(/))).toEqual(
      new Set(['apps/server/src/orchestrator.ts']),
    )
  })
})
