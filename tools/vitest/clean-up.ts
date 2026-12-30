import { rmSync } from 'node:fs'
import path from 'node:path'

/** After the last test: the folder config.ts named, if any test wrote to it. */
export function teardown(): void {
  const folder = path.dirname(process.env['HARNESS_DATA_DIR']!)
  if (!path.basename(folder).startsWith('syntax-tests-')) return
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
}
