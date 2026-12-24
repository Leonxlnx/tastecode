/**
 * The team's test build of one commit: an unsigned Windows installer, or an ad-hoc signed Mac
 * disk image for this Mac's architecture. Never a release: nothing here publishes, uploads or
 * reads a secret, and the packaged app never looks for updates. See "Test builds" in
 * docs/RELEASING.md; the CI workflow runs it when it is started with `test_build`.
 *
 *   node tools/scripts/test-build.js package <directory>   package what `pnpm build` left
 *   node tools/scripts/test-build.js check <directory>     install and start the packaged file
 *
 * `check` installs the app and starts it, so it runs on GitHub's own runners only.
 */
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { assertCommitSha, desktopDirectory, isMain, repositoryRoot } from './release-manifest.js'
import { assertInstallerProofHost, packagingAsar } from './verify-release-assets.js'

const desktop = JSON.parse(readFileSync(path.join(desktopDirectory, 'package.json'), 'utf8'))
const START_LIMIT_MS = 180_000
/** The app's first look for updates comes 15 seconds after its start; a test build has none. */
const UPDATE_CHECK_WAIT_MS = 20_000
const DEBUG_PORT = 9333
const FILES = 'files'
const PROOF = 'proof'
const CONSOLE_WINDOWS = path.join(repositoryRoot, 'tools', 'scripts', 'console-windows.cs')

/** What the build is called: `0.6.0-test.<run>+<commit>` in the app, the same parts in its file. */
export function testBuildNames(version, commit, run, platform, arch) {
  assertCommitSha(commit)
  if (!/^\d+$/.test(run)) throw new Error('The run number must be a number')
  const short = commit.slice(0, 7)
  const system = platform === 'win32' ? 'win' : 'mac'
  return {
    version: `${version}-test.${run}+${short}`,
    file: `${desktop.productName}-test-${run}-${short}-${system}-${arch}`,
  }
}

/** electron-builder's arguments for the test build of this platform. */
export function packagerArguments({ platform, arch, directory, commit, names }) {
  const targets =
    platform === 'win32'
      ? ['--win', 'nsis', `--${arch}`]
      : [
          '--mac',
          'dmg',
          `--${arch}`,
          // Apple silicon starts no program without a signature. `-` signs every part of the app
          // for this Mac only, without a certificate. The hardened runtime would refuse the
          // app's own libraries then, since such signatures name no common team.
          '--config.mac.identity=-',
          '--config.mac.hardenedRuntime=false',
          '--config.mac.notarize=false',
        ]
  return [
    ...targets,
    '--publish',
    'never',
    `--config.directories.output=${directory}`,
    `--config.artifactName=${names.file}.\${ext}`,
    `--config.extraMetadata.version=${names.version}`,
    '--config.extraMetadata.tastecodeEdition=dev',
    `--config.extraMetadata.tastecodeTestBuild=${commit}`,
  ]
}

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 30 * 60_000,
    ...options,
  })
  if (result.error) throw result.error
  if (result.signal || result.status !== 0)
    throw new Error(
      `${path.basename(executable)} failed (${result.signal ?? result.status}) ${result.stderr ?? ''}`,
    )
  return result
}

async function packageTestBuild(directory) {
  const commit = process.env.GITHUB_SHA ?? ''
  const names = testBuildNames(
    desktop.version,
    commit,
    process.env.GITHUB_RUN_NUMBER ?? '',
    process.platform,
    process.arch,
  )
  await mkdir(path.join(directory, FILES), { recursive: true })
  // No certificate may come in from outside: the build is what its name says.
  const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
  for (const name of Object.keys(env))
    if (/^(?:CSC_|WIN_CSC_|APPLE_)/.test(name) && name !== 'CSC_IDENTITY_AUTO_DISCOVERY')
      delete env[name]
  const { resolve } = createRequire(path.join(desktopDirectory, 'package.json'))
  run(
    process.execPath,
    [
      resolve('electron-builder/cli.js'),
      ...packagerArguments({
        platform: process.platform,
        arch: process.arch,
        directory,
        commit,
        names,
      }),
    ],
    { cwd: desktopDirectory, env },
  )
  const file = `${names.file}.${process.platform === 'win32' ? 'exe' : 'dmg'}`
  await rename(path.join(directory, file), path.join(directory, FILES, file))
  console.log(`Packaged ${file} from ${commit}`)
}

/** The one packaged file. */
async function packagedFile(directory) {
  const files = await readdir(path.join(directory, FILES))
  if (files.length !== 1) throw new Error(`Expected one packaged file, found ${files.length}`)
  return path.join(directory, FILES, files[0])
}

/** Every Mach-O file below a folder: apps, frameworks, native modules and helpers. */
export async function machFiles(folder) {
  const found = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name)
    if (entry.isDirectory()) found.push(...(await machFiles(file)))
    else if (entry.isFile() && isMach(file)) found.push(file)
  }
  return found
}

function isMach(file) {
  const head = Buffer.alloc(8)
  const descriptor = openSync(file, 'r')
  try {
    if (readSync(descriptor, head, 0, 8, 0) < 8) return false
  } finally {
    closeSync(descriptor)
  }
  const magic = head.readUInt32BE(0)
  // A universal file starts like a Java class; the number after it (its parts) tells them apart.
  if (magic === 0xcafebabe) return head.readUInt32BE(4) < 32
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)
}

/** Copies the app out of the disk image, as a person would, and checks every signature in it. */
async function installMac(image, folder) {
  const mount = path.join(folder, 'image')
  await mkdir(mount)
  run('/usr/bin/hdiutil', ['attach', image, '-nobrowse', '-readonly', '-mountpoint', mount])
  const name = `${desktop.productName}.app`
  const app = path.join(folder, name)
  try {
    run('/usr/bin/ditto', [path.join(mount, name), app])
  } finally {
    run('/usr/bin/hdiutil', ['detach', mount, '-force'])
  }
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
  run('/usr/bin/codesign', ['--display', '--entitlements', '-', '--verbose=2', app])
  const code = await machFiles(app)
  for (const file of code) run('/usr/bin/codesign', ['--verify', '--strict', file])
  console.log(`codesign accepts the app and each of its ${code.length} programs and libraries:`)
  for (const file of code) console.log(`  ${path.relative(app, file)}`)
  const binary = path.join(app, 'Contents', 'MacOS', desktop.productName)
  run('/usr/bin/lipo', ['-archs', binary])
  return { app, executable: binary, resources: path.join(app, 'Contents', 'Resources') }
}

function installWindows(installer, folder) {
  const app = path.join(folder, 'app')
  // Verbatim: NSIS reads /D up to the end of the line and takes no quotes.
  run(installer, ['/S', `/D=${app}`], { windowsVerbatimArguments: true })
  const executable = path.join(app, `${desktop.build.win.executableName}.exe`)
  if (!existsSync(executable)) throw new Error('The installer left no app')
  return { app, executable, resources: path.join(app, 'resources') }
}

/** console-windows.cs as a program: it counts console windows and stands in for such programs. */
function buildProbe(folder) {
  const probe = path.join(folder, 'console.exe')
  const framework = path.join(process.env['SystemRoot'], 'Microsoft.NET', 'Framework64')
  run(path.join(framework, 'v4.0.30319', 'csc.exe'), ['/nologo', `/out:${probe}`, CONSOLE_WINDOWS])
  return probe
}

/** Notes the console windows that appear on this desktop until the returned function is called. */
async function watchWindows(probe, folder, name) {
  const report = path.join(folder, `${name}.txt`)
  const stopFile = path.join(folder, `${name}.stop`)
  const watcher = spawn(probe, ['watch', report, stopFile], { stdio: 'ignore', windowsHide: true })
  const ended = new Promise((resolve) => watcher.once('exit', resolve))
  await until('the console windows are watched', 30_000, () => existsSync(report))
  return async () => {
    await writeFile(stopFile, '')
    if ((await ended) !== 0) throw new Error('The console windows could not be counted')
    return (await readFile(report, 'utf8')).split(/\r?\n/).filter(Boolean)
  }
}

/**
 * No black window: neither the app nor the console programs its agents started may have opened
 * one. The same program started without a console opens one here, or the count proves nothing.
 */
async function checkWindows(probe, folder, proof, opened) {
  const seen = await watchWindows(probe, folder, 'control')
  const control = spawn(probe, ['launch', probe, 'hold', '2000', path.join(folder, 'control')], {
    stdio: 'ignore',
    detached: true,
  })
  await new Promise((resolve) => control.once('exit', resolve))
  const known = await seen()
  const programs = (await readdir(folder)).filter((name) => name.startsWith('agent-program-'))
  const consoles = await Promise.all(
    programs.map((name) => readFile(path.join(folder, name), 'utf8')),
  )
  const report = [
    `Console windows while the app ran: ${opened.length}`,
    ...opened,
    `Console programs its agents started: ${consoles.length} (${[...new Set(consoles)].join(', ')})`,
    `Console windows of the same program started without a console: ${known.length}`,
    ...known,
  ].join('\n')
  console.log(report)
  await writeFile(path.join(proof, 'console-windows.txt'), `${report}\n`)
  if (known.length === 0) throw new Error('A console window would not have been seen')
  if (consoles.length === 0) throw new Error('No agent started a console program')
  if (opened.length > 0) throw new Error('The app or an agent opened a console window')
}

/**
 * Stand-ins for the agents' own programs: they name a version, note the call and end. On Windows
 * they also start a console program as the python.exe of a virtual environment does, through a
 * launcher, and say nothing about a window.
 */
async function standInAgents(folder, probe) {
  const bin = path.join(folder, 'agents')
  const calls = path.join(folder, 'agent-calls.txt')
  await mkdir(bin)
  await writeFile(calls, '')
  const script = path.join(bin, 'stand-in.cjs')
  const consoleProgram = probe
    ? `const probe = ${JSON.stringify(probe)}
const file = ${JSON.stringify(path.join(folder, 'agent-program-'))} + process.pid
require('node:child_process').spawn(probe, ['launch', probe, 'hold', '1500', file], { stdio: 'ignore' })
`
    : ''
  await writeFile(
    script,
    `require('node:fs').appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n')\nconsole.log('9.9.9 (stand-in)')\n${consoleProgram}`,
  )
  for (const name of ['claude', 'codex', 'grok']) {
    if (process.platform === 'win32')
      await writeFile(
        path.join(bin, `${name}.cmd`),
        `@"${process.execPath}" "${script}" ${name} %*\r\n`,
      )
    else {
      const file = path.join(bin, name)
      await writeFile(file, `#!/bin/sh\nexec "${process.execPath}" "${script}" ${name} "$@"\n`)
      await chmod(file, 0o755)
    }
  }
  return { bin, calls }
}

/** The app's own folders, all new and empty, and the stand-ins first on PATH. */
async function startEnvironment(folder, bin) {
  const env = { ...process.env }
  const pathName = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
  env[pathName] = `${bin}${path.delimiter}${env[pathName] ?? ''}`
  delete env['ELECTRON_RUN_AS_NODE']
  for (const [name, child] of [
    ['HARNESS_DESKTOP_DATA_DIR', 'data'],
    ['HARNESS_DATA_DIR', 'data'],
    ['HARNESS_CONFIG_DIR', 'config'],
    ['HARNESS_DESKTOP_DOWNLOADS_DIR', 'downloads'],
    ['CLAUDE_CONFIG_DIR', 'claude'],
    ['CODEX_HOME', 'codex'],
    ['GROK_HOME', 'grok'],
  ]) {
    env[name] = path.join(folder, child)
    await mkdir(env[name], { recursive: true })
  }
  env['HARNESS_DEBUG_PORT'] = String(DEBUG_PORT)
  return env
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what, limit, look) {
  const end = Date.now() + limit
  for (;;) {
    const found = await look()
    if (found) return found
    if (Date.now() > end) throw new Error(`The app did not get as far as this: ${what}`)
    await sleep(500)
  }
}

/** The window's page over the DevTools protocol. */
async function connectPage(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error('The window could not be read'))
  })
  let last = 0
  const waiting = new Map()
  const events = []
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id === undefined) return void events.push(message)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++last
      const timer = setTimeout(() => reject(new Error(`${method} was not answered`)), 30_000)
      waiting.set(id, (message) => {
        clearTimeout(timer)
        if (message.error) reject(new Error(`${method}: ${message.error.message}`))
        else resolve(message.result)
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  return { send, evaluate, events, close: () => socket.close() }
}

/** Frames the window got from the app's own server. */
export function framesFrom(events, port) {
  const own = new Set(
    events
      .filter(
        ({ method, params }) =>
          method === 'Network.webSocketCreated' && new URL(params.url).host === `127.0.0.1:${port}`,
      )
      .map(({ params }) => params.requestId),
  )
  return events.filter(
    ({ method, params }) =>
      method === 'Network.webSocketFrameReceived' && own.has(params.requestId),
  ).length
}

/** Starts the installed app once and waits until its server answers and its window has loaded. */
async function startOnce(executable, folder, proof) {
  const probe = process.platform === 'win32' ? buildProbe(folder) : undefined
  const { bin, calls } = await standInAgents(folder, probe)
  const env = await startEnvironment(folder, bin)
  const windows = probe && (await watchWindows(probe, folder, 'windows'))
  let output = ''
  const started = Date.now()
  const app = spawn(executable, [], {
    cwd: folder,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let ended
  app.once('exit', (code, signal) => (ended = `ended with ${signal ?? code}`))
  app.once('error', (error) => (ended = `did not start: ${error.message}`))
  for (const stream of [app.stdout, app.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => (output += chunk))
  }
  const alive = () => {
    if (ended) throw new Error(`The app ${ended}`)
  }
  const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)} s`
  try {
    const port = await until('its server listens', START_LIMIT_MS, () => {
      alive()
      return /\[server\] listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1]
    })
    console.log(`Its server listens on 127.0.0.1:${port} after ${seconds()}`)
    const target = await until('its window opens', START_LIMIT_MS, async () => {
      alive()
      const pages = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then(
        (answer) => answer.json(),
        () => [],
      )
      return pages.find(({ type, url }) => type === 'page' && url.includes('/ui/index.html'))
    })
    const page = await connectPage(target)
    await page.send('Network.enable')
    await page.send('Page.enable')
    // Loaded a second time under observation, so the server's answers can be counted.
    await page.send('Page.reload')
    const text = await until('its window shows the interface', START_LIMIT_MS, async () => {
      alive()
      return page
        .evaluate(
          `document.readyState === 'complete' && document.getElementById('root')?.innerText.trim()`,
        )
        .catch(() => undefined)
    })
    const frames = await until('its server answers the window', START_LIMIT_MS, () => {
      alive()
      return framesFrom(page.events, port)
    })
    console.log(
      `Its window has loaded and got ${frames} answers from the server after ${seconds()}`,
    )
    console.log(`Visible to the person: ${await page.evaluate('document.visibilityState')}`)
    await sleep(UPDATE_CHECK_WAIT_MS)
    alive()
    const update = await page.evaluate('window.harness.getUpdateState()')
    console.log(`Updates: ${JSON.stringify(update)}`)
    if (update.status !== 'unsupported') throw new Error('A test build must never look for updates')
    const picture = await page.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(path.join(proof, 'window.png'), Buffer.from(picture.data, 'base64'))
    await writeFile(path.join(proof, 'window.txt'), `${text}\n`)
    console.log(`The window's text:\n${text.slice(0, 600)}`)
    console.log(`Calls of the stand-in agents:\n${await readFile(calls, 'utf8')}`)
    page.close()
    await stop(app, () => ended)
    console.log(`Stopped after ${seconds()}`)
    if (probe) await checkWindows(probe, folder, proof, await windows())
  } finally {
    await writeFile(path.join(proof, 'app.log'), output)
    if (!ended) app.kill('SIGKILL')
  }
}

/** Ends the app: asked to on a Mac, where it quits in order; with its whole tree on Windows. */
async function stop(app, ended) {
  if (process.platform === 'win32')
    run('taskkill.exe', ['/pid', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
  else app.kill('SIGTERM')
  await until('it ends when asked', 30_000, ended)
}

async function checkTestBuild(directory) {
  // It installs an app over whatever is there, and starts it.
  assertInstallerProofHost()
  const file = await packagedFile(directory)
  const proof = path.join(directory, PROOF)
  await mkdir(proof, { recursive: true })
  // By its real path: a Mac's temporary folder is behind a link, and the native proof below knows
  // itself by its path. Started through the link it did nothing and ended well.
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), 'test-build-')))
  const { app, executable, resources } =
    process.platform === 'win32' ? installWindows(file, folder) : await installMac(file, folder)
  const asar = packagingAsar()
  const manifest = JSON.parse(
    asar.extractFile(path.join(resources, 'app.asar'), 'package.json').toString('utf8'),
  )
  console.log(`Version ${manifest.version}, commit ${manifest.tastecodeTestBuild}`)
  if (manifest.tastecodeTestBuild !== process.env.GITHUB_SHA)
    throw new Error('The packaged app names another commit')
  const { stdout } = run(
    process.execPath,
    [
      path.join(desktopDirectory, 'scripts', 'run-native-binding-proof.js'),
      process.platform === 'win32' ? executable : app,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 5 * 60_000 },
  )
  console.log(stdout.trim())
  if (!stdout.includes('proofs passed')) throw new Error('The native modules were not tried')
  await startOnce(executable, folder, proof)
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(
    (error) => console.warn(`Left behind: ${error.message}`),
  )
}

if (isMain(import.meta.url)) {
  const [command, directory] = process.argv.slice(2)
  if (!directory || !['package', 'check'].includes(command))
    throw new Error('Usage: node tools/scripts/test-build.js <package|check> <directory>')
  await (command === 'package' ? packageTestBuild : checkTestBuild)(path.resolve(directory))
}
