import { defineConfig } from 'vitest/config'
import { ALL_PACKAGES, testWorkers } from './tools/vitest/package-tests.js'

process.env[ALL_PACKAGES] = '1'

/** Every package's tests in one run; the workers go to whichever package still has files. */
export default defineConfig({
  test: {
    projects: [
      'apps/desktop/vitest.config.js',
      'apps/server/vitest.config.js',
      'apps/ui/vitest.config.js',
      'packages/*/vitest.config.js',
    ],
    maxWorkers: testWorkers,
  },
})
