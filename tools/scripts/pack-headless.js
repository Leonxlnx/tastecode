/**
 * Packs the compiled server as `syntax-host`, an npm package for a computer that never had the
 * desktop app. `pnpm pack:headless` compiles first, then runs this:
 *
 *   node tools/scripts/pack-headless.js [--output <file>] [--with-skills]
 *
 * The package keeps the checkout's own layout, so the server finds its files as it does here:
 *
 *   bin/syntax-host.js                   hands its arguments to `harness devices`
 *   lib/apps/server/dist                 the server
 *   lib/node_modules/@harness/*          the workspace packages it uses
 *   lib/packages/default-skills/bundle   the skills agents get, with --with-skills
 *
 * npm never reads `lib/node_modules`. The workspace packages are not in the registry, and a name
 * npm knew of would be looked up there, where anyone could own it.
 */
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import ts from 'typescript'
import {
  bundleRoot,
  readManifest,
  verifyBundle,
} from '../../packages/default-skills/scripts/sync.js'
import { tarball } from './pack-headless-tar.js'
import { readProduct } from './product-name.js'

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const NAME = 'syntax-host'
const ENTRY = 'lib/apps/server/dist/cli.js'
const SKILLS = 'lib/packages/default-skills/bundle'
const PACKAGES = 'lib/node_modules'

/** Machine code, loaded on first use of the system's keychain. A host keeps its key in a file. */
const OPTIONAL = new Set(['@napi-rs/keyring'])

/**
 * Loaded only when a window of the app opens a terminal, and a host has no window. It is 26 MB,
 * and has an install script that newer package managers stop at.
 */
const LEFT_OUT = new Set(['node-pty'])

/**
 * Shipped inside the package. Declared, npm would also fetch the copy of `claude` that belongs to
 * it (about 290 MB), which the adapter never starts: it uses the one the user installed.
 */
const CARRIED = new Map([
  ['@anthropic-ai/claude-agent-sdk', ['LICENSE.md', 'README.md', 'package.json', 'sdk.mjs']],
])

/** The server only asks whether an attachment is a design brief. The rest needs 41 MB of pictures. */
const PARTS = new Map([['@harness/design-agent', new Set(['attachment.ts'])]])

/** `generated` holds the types of Codex's protocol, and no code. */
const NOT_SHIPPED = /(?:^|\/)generated\/|\.(?:bench|d|profile|test|test-support)\.ts$/

/** Asked for only by workers that run from TypeScript sources. */
const CHECKOUT_ONLY = new Set(['tsx/esm/api'])

export async function collectHeadlessPackage({ root = repositoryRoot, skills } = {}) {
  const files = new Map()
  const add = (name, body, mode = 0o644) => files.set(name, { body: Buffer.from(body), mode })
  const server = await workspace(path.join(root, 'apps', 'server'))
  const packages = await workspacesUsed(root, server)
  await addCompiled(add, 'lib/apps/server', server)
  for (const used of packages) await addCompiled(add, `${PACKAGES}/${used.manifest.name}`, used)

  const outside = await outsidePackages([server, ...packages])
  for (const [name, parts] of CARRIED) {
    const found = outside.get(name)
    if (!found) continue
    for (const part of parts)
      add(`${PACKAGES}/${name}/${part}`, await readFile(path.join(found.directory, part)))
    outside.delete(name)
  }
  for (const name of LEFT_OUT) outside.delete(name)

  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md'])
    add(name, await readFile(path.join(root, name)))
  await addFolder(add, 'licenses', path.join(root, 'licenses'))
  if (skills) await addFolder(add, SKILLS, skills)

  const { engines } = await readJson(path.join(root, 'package.json'))
  add(`bin/${NAME}.js`, launcher(engines.node), 0o755)
  const versions = (optional) =>
    Object.fromEntries(
      [...outside]
        .filter(([name]) => OPTIONAL.has(name) === optional)
        .map(([name, { version }]) => [name, version])
        .sort(([left], [right]) => left.localeCompare(right)),
    )
  const manifest = {
    name: NAME,
    version: (await readJson(path.join(root, 'apps', 'desktop', 'package.json'))).version,
    description: `The ${readProduct(root).name} host for a computer without the desktop app.`,
    license: 'Apache-2.0',
    // A tarball to install, and never one to publish by accident.
    private: true,
    type: 'module',
    bin: { [NAME]: `bin/${NAME}.js` },
    engines,
    dependencies: versions(false),
    optionalDependencies: versions(true),
  }
  add('package.json', json(manifest))

  const problems = [
    ...missingModules(files, new Set(outside.keys())),
    ...privatePaths(files, [root, os.homedir()]),
  ]
  if (problems.length > 0)
    throw new Error(`The package would not work elsewhere:\n  ${problems.join('\n  ')}`)
  return { files, manifest }
}

export async function packHeadless({ output, ...options }) {
  const { files, manifest } = await collectHeadlessPackage(options)
  const sorted = [...files].sort(([left], [right]) => (left < right ? -1 : 1))
  const archive = tarball(sorted.map(([name, file]) => [`package/${name}`, file]))
  const partial = `${output}.${process.pid}.partial`
  await mkdir(path.dirname(output), { recursive: true })
  try {
    await writeFile(partial, archive)
    await rename(partial, output)
  } finally {
    await rm(partial, { force: true })
  }
  return { bytes: archive.length, files: files.size, manifest }
}

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))
const json = (value) => `${JSON.stringify(value, null, 2)}\n`

async function workspace(directory) {
  return { directory, manifest: await readJson(path.join(directory, 'package.json')) }
}

/** The workspace packages the server needs, directly or through another one. */
async function workspacesUsed(root, server) {
  const byName = new Map()
  const folder = path.join(root, 'packages')
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const found = await workspace(path.join(folder, entry.name))
    byName.set(found.manifest.name, found)
  }
  const used = new Set()
  const queue = [server]
  for (const { manifest } of queue) {
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
      if (!version.startsWith('workspace:')) continue
      const found = byName.get(name)
      if (!found) throw new Error(`${manifest.name} needs ${name}, which is not in packages/.`)
      if (used.has(found)) continue
      used.add(found)
      queue.push(found)
    }
  }
  return [...used]
}

/**
 * What tsc made of each source file. `dist` itself is not asked: files of deleted sources stay
 * there, and so do tests and type listings.
 */
async function addCompiled(add, target, { directory, manifest }) {
  const parts = PARTS.get(manifest.name)
  const shipped = new Set()
  for (const file of await filesIn(path.join(directory, 'src'))) {
    if (!file.endsWith('.ts') || NOT_SHIPPED.test(file) || (parts && !parts.has(file))) continue
    const output = `dist/${file.slice(0, -'.ts'.length)}.js`
    let code
    try {
      code = await readFile(path.join(directory, output), 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      throw new Error(`${manifest.name} is not compiled (no ${output}). Run pnpm pack:headless.`)
    }
    add(`${target}/${output}`, code.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n'))
    shipped.add(`./${output}`)
  }
  const exported = Object.entries(manifest.exports ?? {})
    .map(([name, entry]) => [name, entry.default])
    .filter(([, file]) => shipped.has(file))
  add(
    `${target}/package.json`,
    json({
      name: manifest.name,
      version: manifest.version,
      private: true,
      type: manifest.type,
      ...(exported.length > 0 ? { exports: Object.fromEntries(exported) } : {}),
    }),
  )
}

/** Every registry package in use, in the one version this checkout installed and tested. */
async function outsidePackages(workspaces) {
  const found = new Map()
  for (const { directory, manifest } of workspaces) {
    for (const [name, wanted] of Object.entries(manifest.dependencies ?? {})) {
      if (wanted.startsWith('workspace:')) continue
      const installed = path.join(directory, 'node_modules', ...name.split('/'))
      const { version } = await readJson(path.join(installed, 'package.json'))
      const other = found.get(name)
      if (other && other.version !== version)
        throw new Error(`${name} is installed as ${other.version} and as ${version}.`)
      found.set(name, { directory: installed, version })
    }
  }
  return found
}

async function addFolder(add, target, directory) {
  for (const file of await filesIn(directory))
    add(`${target}/${file}`, await readFile(path.join(directory, file)))
}

/** The files below a folder, with forward slashes on every system. */
async function filesIn(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
    .map((file) => file.split(path.sep).join('/'))
    .sort()
}

/** `devices` may be there already: in a command copied from the app, or one that starts itself. */
function launcher(engine) {
  const [, major, minor] = /^>=(\d+)\.(\d+)\.\d+$/.exec(engine) ?? []
  if (!major) throw new Error(`The Node.js range ${engine} is not a plain minimum.`)
  return `#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number)
if (major > ${major} || (major === ${major} && minor >= ${minor})) {
  if (process.argv[2] !== 'devices') process.argv.splice(2, 0, 'devices')
  await import('../${ENTRY}')
} else {
  console.error(\`${NAME} needs Node.js ${major}.${minor} or newer. This is \${process.version}.\`)
  process.exitCode = 1
}
`
}

/** Imports and bundled files the packed code asks for that would not be there. */
function missingModules(files, declared) {
  const problems = []
  const folders = new Set()
  for (const name of files.keys())
    for (let at = name.lastIndexOf('/'); at > 0; at = name.lastIndexOf('/', at - 1))
      folders.add(name.slice(0, at))
  const exportsOf = new Map()
  for (const [name, { body }] of files) {
    if (!name.startsWith(`${PACKAGES}/@harness/`) || !name.endsWith('/package.json')) continue
    const { name: packageName, exports } = JSON.parse(body)
    exportsOf.set(packageName, exports ?? {})
  }

  const found = (importer, request) => {
    if (isBuiltin(request) || CHECKOUT_ONLY.has(request)) return true
    if (request.startsWith('.'))
      return files.has(path.posix.join(path.posix.dirname(importer), request))
    const parts = request.split('/')
    const packageName = parts.splice(0, request.startsWith('@') ? 2 : 1).join('/')
    const own = exportsOf.get(packageName)
    if (own) return Object.hasOwn(own, ['.', ...parts].join('/'))
    return declared.has(packageName) || CARRIED.has(packageName) || LEFT_OUT.has(packageName)
  }
  for (const [name, { body }] of files) {
    if (!name.endsWith('.js') || name.startsWith(`${SKILLS}/`)) continue
    const code = body.toString('utf8')
    for (const { fileName } of ts.preProcessFile(code, true, true).importedFiles)
      if (!found(name, fileName)) problems.push(`${name} needs ${fileName}`)
    for (const [, file] of code.matchAll(/new URL\(\s*'([^']+)',\s*import\.meta\.url/g)) {
      const target = path.posix.join(path.posix.dirname(name), file).replace(/\/$/, '')
      // A server without the skills lists none.
      if (target !== SKILLS && !files.has(target) && !folders.has(target))
        problems.push(`${name} needs the file ${file}`)
    }
  }
  return problems
}

/** Where this computer keeps the checkout and its user's files is nobody else's business. */
function privatePaths(files, folders) {
  const spellings = new Set(
    folders.flatMap((folder) => [
      folder,
      folder.replaceAll('\\', '\\\\'),
      folder.replaceAll('\\', '/'),
    ]),
  )
  return [...files]
    .filter(([, { body }]) => [...spellings].some((spelling) => body.includes(spelling)))
    .map(([name]) => `${name} names a folder of this computer`)
}

async function currentSkills() {
  const problems = await verifyBundle(await readManifest())
  if (problems.length > 0)
    throw new Error(
      'The default skills are missing or out of date. Run pnpm --filter @harness/default-skills sync first.',
    )
  return bundleRoot
}

async function main() {
  const { values } = parseArgs({
    options: { output: { type: 'string' }, 'with-skills': { type: 'boolean' } },
  })
  const output = path.resolve(values.output ?? path.join(repositoryRoot, 'release', `${NAME}.tgz`))
  const skills = values['with-skills'] ? await currentSkills() : undefined
  const packed = await packHeadless({ output, skills })
  const megabytes = (packed.bytes / 1024 / 1024).toFixed(1)
  console.log(
    `${NAME} ${packed.manifest.version}: ${packed.files} files, ${megabytes} MB, ${skills ? 'with' : 'without'} the default skills.`,
  )
  console.log(`Install it with: npm install --global "${output}"`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
