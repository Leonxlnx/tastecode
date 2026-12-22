import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { freePort } from './dev-stack.js'

const here = path.dirname(fileURLToPath(import.meta.url))
/** Only bounds a hang: the launcher lists all processes, which takes long on a busy computer. */
const HANG_MS = 600_000

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const stopped = (child) => child.exitCode !== null || child.signalCode !== null

async function until(check) {
  for (;;) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test('a start replaces the one that is still building', { timeout: HANG_MS }, async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'dev-restart-')))
  const launchers = []
  t.after(async () => {
    for (const child of launchers.filter((launcher) => !stopped(launcher))) {
      const gone = once(child, 'exit')
      if (process.platform === 'win32')
        await promisify(execFile)('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'])
      else child.kill('SIGTERM')
      await gone
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10 })
  })

  const scripts = path.join(root, 'tools', 'scripts')
  await mkdir(scripts, { recursive: true })
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}')
  for (const name of ['dev.js', 'dev-stack.js', 'dev-process-ownership.js'])
    await copyFile(path.join(here, name), path.join(scripts, name))
  // A build that never ends: no port opens, and no other part starts.
  const typescript = path.join(root, 'node_modules', 'typescript')
  const builds = path.join(root, 'builds.txt')
  await mkdir(path.join(typescript, 'bin'), { recursive: true })
  await writeFile(path.join(typescript, 'package.json'), '{"type":"commonjs"}')
  await writeFile(
    path.join(typescript, 'bin', 'tsc'),
    `require('node:fs').appendFileSync(process.env.BUILDS, process.pid + ' ')
setTimeout(() => {}, ${HANG_MS})
`,
  )
  const env = {
    ...process.env,
    BUILDS: builds,
    HARNESS_PORT: String(await freePort()),
    HARNESS_UI_PORT: String(await freePort()),
  }

  /** Starts the launcher as `pnpm dev` does; resolves once its build runs. */
  async function start() {
    const child = spawn(process.execPath, ['tools/scripts/dev.js'], {
      cwd: root,
      env,
      windowsHide: true,
    })
    let output = ''
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += chunk))
    const started = launchers.push(child)
    const build = await until(async () => {
      assert.ok(!stopped(child), output)
      const pids = (await readFile(builds, 'utf8').catch(() => '')).split(' ').filter(Boolean)
      return pids[started - 1]
    })
    return { child, build: Number(build) }
  }

  const first = await start()
  const second = await start()
  await until(() => stopped(first.child) && !alive(first.build))
  assert.ok(!stopped(second.child))
  assert.ok(alive(second.build))
  const record = path.join(root, 'node_modules', '.cache', 'tastecode', 'dev-owner.json')
  assert.equal(JSON.parse(await readFile(record, 'utf8')).pid, second.child.pid)
})
