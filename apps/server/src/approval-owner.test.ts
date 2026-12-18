import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Only the person changes how much a chat may do without asking. The one way in is the
 * `thread.setApproval` request of a client the server admitted (the desktop window with its
 * token, or a paired phone); no agent tool, MCP server, event or page has a path of its own.
 * This guard fails when new code calls a mode setter from anywhere else, so that such a
 * path is a decision someone makes on purpose rather than an accident.
 */
const here = path.dirname(fileURLToPath(import.meta.url))

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) return sources(full)
    return entry.name.endsWith('.ts') && !/\.(test|bench)\.ts$/.test(entry.name) ? [full] : []
  })
}

function callers(pattern: RegExp): string[] {
  return sources(here).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line) =>
        pattern.test(line) ? [path.relative(here, file).split(path.sep).join('/')] : [],
      ),
  )
}

describe('who may change a chat’s access mode', () => {
  it('changes a live chat’s mode only from the thread.setApproval request', () => {
    expect(callers(/orchestrator\.setThreadApproval\(/)).toEqual(['server.ts'])
  })

  it('tells a running session its new mode only from that change', () => {
    expect(new Set(callers(/session\.setApproval!?\(/))).toEqual(new Set(['orchestrator.ts']))
  })

  it('saves a mode only where a chat starts, moves, inherits or is imported with one', () => {
    expect(new Set(callers(/store\.setThreadApproval\(/))).toEqual(
      new Set(['orchestrator.ts', 'provider-history.ts']),
    )
  })
})
