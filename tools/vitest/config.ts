import os from 'node:os'
import path from 'node:path'
import { OWN_VARIABLES } from '../../packages/proc/src/own-environment.ts'

/**
 * What the tests of every package that can reach the app's data share: none of them ever opens
 * the real data folder, port or settings of whoever starts them. A chat or a terminal inside the
 * app may carry their addresses, and without any the usual place in the user's profile counts.
 *
 * Vitest loads this file before it starts the processes the test files run in, and those inherit
 * the environment as it is left here: no module of a test can have read the old one.
 */
for (const name of OWN_VARIABLES) delete process.env[name]
const folder = path.join(os.tmpdir(), `syntax-tests-${process.pid}`)
process.env['HARNESS_DATA_DIR'] = path.join(folder, 'data')
process.env['HARNESS_CONFIG_DIR'] = path.join(folder, 'config')

export default {
  test: {
    globalSetup: [path.join(import.meta.dirname, 'clean-up.ts')],
    setupFiles: [path.join(import.meta.dirname, 'remove-held.ts')],
  },
}
