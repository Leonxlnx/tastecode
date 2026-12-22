/**
 * Runs the repository's checks side by side and says at the end which passed.
 *
 *   node tools/scripts/check.js                      everything CI runs
 *   node tools/scripts/check.js format lint          only these parts
 *   node tools/scripts/check.js changed [parts]      only what changed since origin/dev can affect
 *   node tools/scripts/check.js test                 all tests
 *   node tools/scripts/check.js test <file> [flags]  Vitest with these arguments
 *
 * Every part runs to its end, so one failure hides no other. A part's output appears when the
 * part is done: all of it after a failure, its last lines otherwise.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const isWindows = process.platform === 'win32'

/** A dependency's command as a Node script: no .cmd shim, so no shell and no quoting on Windows. */
function bin(name, folder = root) {
  const directory = path.join(folder, 'node_modules', name)
  const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'))
  const entry =
    typeof manifest.bin === 'string'
      ? manifest.bin
      : manifest.bin[name === 'typescript' ? 'tsc' : name]
  return [process.execPath, path.join(directory, entry)]
}

const shell = (command) =>
  isWindows ? ['cmd.exe', '/d', '/s', '/c', command] : ['sh', '-c', command]

const toolTests = () => [
  process.execPath,
  '--test',
  'tools/scripts/*.test.js',
  'packages/default-skills/scripts/*.test.js',
]

const mobile = path.join(root, 'apps', 'mobile')

/** None before the phone app's own install (`npm ci --ignore-scripts` there); CI always runs them. */
function phoneParts() {
  if (!existsSync(path.join(mobile, 'node_modules'))) return {}
  return {
    'phone-types': { command: [...bin('typescript', mobile), '--noEmit'], cwd: mobile },
    'phone-tests': { command: [...bin('vitest', mobile), 'run'], cwd: mobile },
  }
}

/**
 * The parts by name: what to run, and the part that has to finish first.
 * @type {Record<string, { command: string[], cwd?: string, after?: string }>}
 */
export function allParts() {
  return {
    format: { command: [...bin('prettier'), '--check', '.'] },
    lint: { command: [...bin('oxlint'), '.'] },
    typecheck: { command: [...bin('typescript'), '-b'] },
    'tool-tests': { command: toolTests() },
    tests: { command: [...bin('vitest'), 'run'] },
    // Both write the packages' dist folders.
    build: { command: shell('pnpm -r build'), after: 'typecheck' },
    ...phoneParts(),
  }
}

/** Files that differ from where this branch left `base`, committed or not, and still exist. */
export function changedFiles(base = 'origin/dev', folder = root) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: folder, encoding: 'utf8', windowsHide: true })
      .split('\n')
      .filter(Boolean)
  const files = new Set([
    ...git('diff', '--name-only', `${base}...HEAD`),
    ...git('diff', '--name-only', 'HEAD'),
    ...git('ls-files', '--others', '--exclude-standard'),
  ])
  return [...files].filter((file) => existsSync(path.join(folder, file)))
}

/** The phone app compiles the contracts' sources (`paths` in its tsconfig). */
const affectsPhone = (files) =>
  files.some((file) => /^(?:apps\/mobile|packages\/contracts)\//.test(file))

export function changedParts(files, phone = phoneParts()) {
  const parts = {
    typecheck: { command: [...bin('typescript'), '-b'] },
    tests: { command: [...bin('vitest'), 'run', '--changed', 'origin/dev'] },
  }
  // Windows limits a command line to 32,767 characters; above that the whole tree is checked.
  const list = files.join(' ').length < 25_000 ? files : ['.']
  if (list.length) {
    parts.format = { command: [...bin('prettier'), '--check', '--ignore-unknown', ...list] }
  }
  const code = list.filter((file) => file === '.' || /\.[cm]?[jt]sx?$/.test(file))
  // The changed files may all be ones oxlint is told to ignore: generated code, vendored rules.
  if (code.length)
    parts.lint = { command: [...bin('oxlint'), '--no-error-on-unmatched-pattern', ...code] }
  if (files.some((file) => /^(?:tools|\.github|packages\/default-skills)\/|^[^/]+$/.test(file)))
    parts['tool-tests'] = { command: toolTests() }
  return affectsPhone(files) ? { ...parts, ...phone } : parts
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`

function runPart(name, { command, cwd = root }, write) {
  const started = Date.now()
  return new Promise((resolve) => {
    const [file, ...args] = command
    const child = spawn(file, args, {
      cwd,
      env: { ...process.env, FORCE_COLOR: process.stdout.isTTY ? '1' : '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: file === 'cmd.exe',
    })
    const output = []
    child.stdout.on('data', (chunk) => output.push(chunk))
    child.stderr.on('data', (chunk) => output.push(chunk))
    const finish = (ok, error) => {
      const time = Date.now() - started
      const lines = Buffer.concat(output).toString('utf8').trimEnd().split('\n')
      write(`\n${ok ? 'ok    ' : 'FAILED'} ${name} (${seconds(time)})\n`)
      write(`${(ok ? lines.slice(-6) : lines).map((line) => `  ${line}`).join('\n')}\n`)
      if (error) write(`  ${error.message}\n`)
      resolve({ name, ok, time })
    }
    child.once('error', (error) => finish(false, error))
    child.once('close', (code) => finish(code === 0))
  })
}

/** Runs every part, each as soon as the one it waits for is done; resolves to the results. */
export async function runParts(parts, write = (text) => process.stdout.write(text)) {
  const running = new Map()
  const start = (name) => {
    if (!running.has(name)) {
      const part = parts[name]
      const before = part.after && parts[part.after] ? start(part.after) : Promise.resolve()
      running.set(
        name,
        before.then(() => runPart(name, part, write)),
      )
    }
    return running.get(name)
  }
  write(`Running ${Object.keys(parts).join(', ')}\n`)
  const results = await Promise.all(Object.keys(parts).map(start))
  write('\n')
  for (const { name, ok, time } of results)
    write(`${ok ? 'ok    ' : 'FAILED'} ${name.padEnd(16)} ${seconds(time)}\n`)
  return results
}

/**
 * The parts the arguments ask for, and the named ones the change does not touch. An unknown
 * name is an error: a check that never ran must not look like one that passed.
 */
export function wantedParts(args, all, changed) {
  const everything = all()
  const onlyChanged = args[0] === 'changed'
  const names = (onlyChanged ? args.slice(1) : args).flatMap((name) =>
    name === 'test' ? ['tool-tests', 'tests'] : [name],
  )
  for (const name of names)
    if (!Object.hasOwn(everything, name))
      throw new Error(`No part named "${name}". There are: ${Object.keys(everything).join(', ')}`)
  // The build has no shorter form, so `changed` runs it only when somebody names it.
  const parts = onlyChanged ? { build: everything.build, ...changed() } : everything
  const wanted = (name) => (names.length ? names.includes(name) : !onlyChanged || name !== 'build')
  return {
    parts: Object.fromEntries(Object.entries(parts).filter(([name]) => wanted(name))),
    skipped: names.filter((name) => !Object.hasOwn(parts, name)),
  }
}

async function main(args) {
  if (args[0] === 'test' && args.length > 1) {
    const [file, ...vitest] = [...bin('vitest'), 'run', ...args.slice(1)]
    const child = spawn(file, vitest, { cwd: root, stdio: 'inherit' })
    return new Promise((resolve) => child.once('close', (code) => resolve(code ?? 1)))
  }
  let files = []
  const { parts, skipped } = wantedParts(args, allParts, () => {
    files = changedFiles()
    return changedParts(files)
  })
  const results = Object.keys(parts).length ? await runParts(parts) : []
  for (const name of skipped) console.log(`skipped ${name}: nothing you changed affects it`)
  if (args.length === 1 && affectsPhone(files) && !Object.keys(phoneParts()).length)
    console.log(
      'Not checked: the phone app, which these changes affect. Run `npm ci --ignore-scripts` in apps/mobile first.',
    )
  return results.every((result) => result.ok) ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2))
}
