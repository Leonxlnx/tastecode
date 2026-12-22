/**
 * Lets worker threads run this repository's TypeScript sources: preloaded with `--import` by
 * the tests and by the dev server. Vitest and tsx compile what the main thread imports, but a
 * `new Worker(...)` is plain Node: it does not know `./history.js` for history.ts, and warns
 * about the types it removes.
 *
 * Types are only removed, because Node 26 no longer turns TypeScript into code: a file that a
 * worker loads has no enum, namespace or parameter property. Node names the line if one has.
 */
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import { isMainThread } from 'node:worker_threads'

const isSource = (url) => url.startsWith('file:') && !url.includes('/node_modules/')

if (!isMainThread) {
  // Node warns that stripTypeScriptTypes is experimental, once per worker.
  const { emitWarning } = process
  process.emitWarning = (warning, ...rest) => {
    if (!String(warning).includes('stripTypeScriptTypes')) emitWarning(warning, ...rest)
  }
  registerHooks({
    resolve(specifier, context, next) {
      if (/^(?:\.|file:)/.test(specifier) && specifier.endsWith('.js')) {
        const url = new URL(specifier, context.parentURL)
        const source = new URL(url.href.replace(/\.js$/, '.ts'))
        if (isSource(url.href) && !existsSync(url) && existsSync(source))
          return next(source.href, context)
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (!isSource(url) || !url.endsWith('.ts')) return next(url, context)
      const source = readFileSync(fileURLToPath(url), 'utf8')
      return { format: 'module', source: stripTypeScriptTypes(source), shortCircuit: true }
    },
  })
}
