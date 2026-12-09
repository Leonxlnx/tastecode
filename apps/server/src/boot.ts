/**
 * The desktop's entry to the server: turns on V8's compile cache before the
 * server's modules load, then starts it (main.ts). Every launch otherwise
 * parses and compiles the same hundred-odd modules from the app archive
 * before the server can answer the window; with the cache, a launch after
 * the first reads what an earlier one compiled. The cache checks each
 * module's source, so an update simply compiles again.
 *
 * The folder comes from the desktop (`HARNESS_COMPILE_CACHE_DIR`, in its own
 * data folder); without it, as under `pnpm dev` or a plain `node`, nothing is
 * cached. Only node: built-ins are imported here, so nothing compiles before
 * the cache is on.
 */
import module from 'node:module'

/** When the modules loaded after listening are written to the cache too. */
const FLUSH_AFTER_MS = 15_000

const directory = process.env['HARNESS_COMPILE_CACHE_DIR']
// Not passed on to the agent CLIs and terminals this server starts.
delete process.env['HARNESS_COMPILE_CACHE_DIR']
const cached = directory ? enable(directory) : false

await import('./main.js')

if (cached) {
  // Modules loaded later (the provider scan, adapters) join the cache too:
  // written out once launch work has loaded them. Node writes it at exit as
  // well, which a killed server never reaches.
  setTimeout(() => flush(), FLUSH_AFTER_MS).unref()
}

function enable(folder: string): boolean {
  try {
    module.enableCompileCache?.(folder)
    return true
  } catch {
    // Runs without the cache.
    return false
  }
}

function flush(): void {
  try {
    module.flushCompileCache?.()
  } catch {
    // The cache is a hint.
  }
}
