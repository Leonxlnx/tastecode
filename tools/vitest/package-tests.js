/**
 * The one test setup of this repository. Every package's config calls it, so `pnpm test` at
 * the root (all packages in one Vitest run) and `npx vitest run <file>` in a package behave
 * the same.
 */
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Workspace packages export their TypeScript sources under this condition, next to the built
 * files everything else uses. Tests and the dev server read the sources, so neither runs
 * against a build that is missing or older than the change under test.
 */
const SOURCE_CONDITION = '@harness/source'

/** Set by the root config: its worker limit then holds for all packages together. */
export const ALL_PACKAGES = 'HARNESS_TEST_ALL_PACKAGES'

/**
 * Many tests start Git, shells and helper processes of their own. A worker per core then
 * overloads the machine until tests with real file I/O miss their time limits.
 * `--maxWorkers` and VITEST_MAX_WORKERS still win.
 */
export const testWorkers = Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2)))

/**
 * A test's limit only bounds a hang: Vitest's five seconds are too few for real Git and file
 * I/O on a busy Windows machine, where starting one process can take a second.
 */
const TIMEOUT_MS = 60_000

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * @param {string} configUrl The calling config's import.meta.url.
 * @returns {import('vitest/config').ViteUserConfig}
 */
export function packageTests(configUrl) {
  const packageRoot = path.dirname(fileURLToPath(configUrl))
  // Vitest adds its own conditions: the first list serves DOM tests, the second Node tests.
  const resolve = { conditions: [SOURCE_CONDITION] }
  return {
    root: packageRoot,
    resolve,
    ssr: { resolve },
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      ...(process.env[ALL_PACKAGES] ? {} : { maxWorkers: testWorkers }),
      testTimeout: TIMEOUT_MS,
      hookTimeout: TIMEOUT_MS,
      expect: { poll: { timeout: TIMEOUT_MS / 2 } },
      provide: { packageRoot },
      setupFiles: [path.join(here, 'setup.js')],
      execArgv: ['--import', pathToFileURL(path.join(here, '../scripts/worker-sources.js')).href],
    },
  }
}
