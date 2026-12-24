import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The server's message schemas (the `methods` and `channels` tables of `@harness/contracts`)
 * are built when their module runs, a long task in front of the first paint if the launch
 * bundle holds them. The transport loads them as a chunk of its own (`lib/transport.ts`,
 * `#loadValidation`), so they stay out of the launch bundle only while no module the page
 * loads at once takes either table, or the whole entry, by a static import. A test helper
 * re-exported from `core/dev-agents.ts` once did, and kept every schema in it.
 */
const ROOT_ENTRY = '@harness/contracts'
const TABLES = new Set(['methods', 'channels', '*'])
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/** A static import or re-export: `type` when the whole statement is one (then it's erased). */
const FROM =
  /^(?:import|export)\s+(type\s+)?((?:[\w$]+\s*,\s*)?(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)|[\w$]+)\s+from\s+['"]([^'"]+)['"]/gm
const BARE = /^import\s+['"]([^'"]+)['"]/gm

type Load = { specifier: string; names: string[] }

/** The names a statement takes: `*` for a whole module, none for a type or a bare import. */
function namesOf(clause: string): string[] {
  if (clause.includes('*')) return ['*']
  const braces = /\{([^}]*)\}/.exec(clause)?.[1] ?? ''
  return braces
    .split(',')
    .map((one) => one.trim())
    .filter((one) => one && !one.startsWith('type '))
    .map((one) => one.split(/\s+as\s+/)[0]!)
}

/** What a module loads with it: every static import that is still there once types are gone. */
function loads(file: string): Load[] {
  const text = readFileSync(file, 'utf8')
  const found: Load[] = []
  for (const match of text.matchAll(FROM)) {
    if (!match[1]) found.push({ specifier: match[3]!, names: namesOf(match[2]!) })
  }
  for (const match of text.matchAll(BARE)) found.push({ specifier: match[1]!, names: [] })
  return found
}

const isFile = (file: string) => existsSync(file) && statSync(file).isFile()

/** The source file a relative import names, if it is one of the interface's own modules. */
function resolve(from: string, specifier: string): string | undefined {
  const target = path.resolve(path.dirname(from), specifier.replace(/\?.*$/, ''))
  const bare = target.replace(/\.js$/, '')
  return [
    target,
    `${bare}.ts`,
    `${bare}.tsx`,
    path.join(target, 'index.ts'),
    path.join(target, 'index.tsx'),
  ].find((candidate) => /\.tsx?$/.test(candidate) && isFile(candidate))
}

/** Every module the page's first module loads at once, with the module that loads it. */
function launchModules(): Map<string, string | undefined> {
  const entry = path.join(src, 'main.tsx')
  const seen = new Map<string, string | undefined>([[entry, undefined]])
  const queue = [entry]
  for (let file = queue.pop(); file; file = queue.pop()) {
    for (const { specifier } of loads(file)) {
      if (!specifier.startsWith('.')) continue
      const target = resolve(file, specifier)
      if (!target || seen.has(target)) continue
      seen.set(target, file)
      queue.push(target)
    }
  }
  return seen
}

const named = (file: string) => path.relative(src, file).split(path.sep).join('/')

describe('the launch bundle', () => {
  it('takes none of the server’s message schemas', () => {
    const modules = launchModules()
    // The walk has to have gone through the engine, and not into the chunk loaded later.
    expect(modules.has(path.join(src, 'engine', 'lib', 'transport.ts'))).toBe(true)
    expect(modules.has(path.join(src, 'engine', 'lib', 'transport-validation.ts'))).toBe(false)

    const offenders: string[] = []
    for (const file of modules.keys()) {
      const taken = loads(file)
        .filter((load) => load.specifier === ROOT_ENTRY)
        .flatMap((load) => load.names.filter((name) => TABLES.has(name)))
      if (taken.length === 0) continue
      const chain = [named(file)]
      for (let by = modules.get(file); by; by = modules.get(by)) chain.push(named(by))
      offenders.push(`${taken.join(', ')}: ${chain.join(' <- ')}`)
    }
    expect(offenders).toEqual([])
  })
})
