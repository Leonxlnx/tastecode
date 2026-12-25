/**
 * The packaged server as a few files (apps/server/dist/packaged.js and the parts it loads later,
 * packaged-*.js) in place of the more than 300 that Node otherwise finds, opens, reads and links
 * one after the other before the server listens. Built from the compiled files; an unpackaged run
 * keeps those. Same reason and same splitting as build-main.js: each dynamic `import()` stays in
 * a file of its own.
 *
 * It lies beside the compiled server, so what the server finds next to itself (its worker
 * threads) is found as before. Code of the other workspace packages asks for its files the same
 * way; bundled it would look beside the server, so there `import.meta.url` is written as the
 * place of the package's own compiled file, which ships too.
 */
import { build } from 'esbuild'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const packages = path.join(here, '../../../packages')
export const SERVER_DIST = path.join(here, '../../server/dist')

/** @type {import('esbuild').Plugin} */
const ownPlaces = {
  name: 'own-places',
  setup(bundler) {
    bundler.onLoad(
      { filter: /[\\/]packages[\\/][^\\/]+[\\/]dist[\\/].*\.js$/ },
      ({ path: file }) => {
        const [name, ...rest] = path.relative(packages, file).split(path.sep)
        const text = readFileSync(file, 'utf8')
        if (name === '..' || !text.includes('import.meta.url')) return undefined
        const beside = JSON.stringify(`./${rest.slice(1).join('/')}`)
        const own = `new URL(${beside}, import.meta.resolve('@harness/${name}')).href`
        return { contents: text.replaceAll('import.meta.url', own), loader: 'js' }
      },
    )
  },
}

export async function buildServer(outdir = SERVER_DIST) {
  for (const file of readdirSync(outdir))
    if (/^packaged(-.*)?\.js$/.test(file)) rmSync(path.join(outdir, file))
  return build({
    entryPoints: { packaged: path.join(SERVER_DIST, 'main.js') },
    outdir,
    chunkNames: 'packaged-[name]-[hash]',
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // Native, loaded from their own packages.
    external: ['node-pty', '@napi-rs/keyring'],
    plugins: [ownPlaces],
    // For the CommonJS packages in it (ws), which ask for Node's own modules with `require`.
    banner: {
      js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);",
    },
    minifySyntax: true,
    minifyWhitespace: true,
    metafile: true,
    logLevel: 'warning',
  })
}

/** The files read before the server listens: the entry and everything it imports statically. */
export function readAtStart({ outputs }) {
  const read = new Set()
  const add = (file) => {
    if (read.has(file)) return
    read.add(file)
    for (const { path: next, kind, external } of outputs[file].imports)
      if (kind === 'import-statement' && !external) add(next)
  }
  add(Object.keys(outputs).find((file) => path.basename(file) === 'packaged.js'))
  return [...read]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { metafile } = await buildServer()
  console.log(`The packaged server reads ${readAtStart(metafile).length} files before it listens.`)
}
